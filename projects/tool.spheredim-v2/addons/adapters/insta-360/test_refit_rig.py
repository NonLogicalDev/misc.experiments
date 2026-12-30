# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy"]
# ///
"""Run with uv run --script addons/adapters/insta-360/test_refit_rig.py."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np
from refit_rig import baseline, read_rig, refit

MEMBERS = [
    dict(prefix="cam0", rotation=[1, 0, 0, 0], translation=[0, 0, 0]),
    dict(prefix="cam1", rotation=[0, 0, 1, 0], translation=[0, 0, -.03]),
]


class RigTests(unittest.TestCase):
    def test_pose_export(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            rig = root / "rig.json"
            rig.write_text(json.dumps({"rigs": [{"members": MEMBERS}]}))
            source = root / "images.txt"
            # Rotate the whole assembly by 180 degrees about Y at the second station.
            source.write_text(
                "1 1 0 0 0 0 0 0 1 train_000000_cam0.png\n\n"
                "2 0 0 1 0 3 0 -4 2 train_000000_cam1.png\n\n"
                "3 0 0 1 0 1 0 0 1 eval_000001_cam0.png\n\n"
                "4 1 0 0 0 2 0 -4 2 eval_000001_cam1.png\n\n"
            )
            output = root / "calibrated"
            subprocess.run([sys.executable, Path(__file__).with_name("refit_rig.py"),
                            source, rig, output], check=True, capture_output=True)
            rows, original, old_offset, relative = read_rig(source)
            result, updated, offset, rotation = read_rig(output / "images.txt")
            np.testing.assert_allclose(offset, [0, 0, -np.linalg.norm(old_offset)])
            np.testing.assert_allclose(relative, rotation)
            for n in original:
                np.testing.assert_allclose(original[n][1], updated[n][1])
            self.assertEqual([r[0][8:] for r in result], [r[0][8:] for r in rows])

    def test_reversed_baseline(self):
        with self.assertRaises(ValueError):
            baseline(np.array([0, 0, 1]), MEMBERS)

    def test_patch_split(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            values = dict(count=1, pair0=[1, 2, 0], ids0=[1, 2, 5],
                          jac0=np.ones((3, 2, 12)), flow0=np.zeros((3, 2)))
            np.savez(root / "0.npz", **values)
            poses = {i: (None, None, "train") for i in (1, 2, 3)}
            _, supported, stats = refit(root, poses, np.zeros(3))
            self.assertEqual(supported, 2)
            self.assertEqual(stats["held_out"], 1)
            poses[2] = (None, None, "eval")
            with self.assertRaises(ValueError):
                refit(root, poses, np.zeros(3))


if __name__ == "__main__":
    unittest.main()
