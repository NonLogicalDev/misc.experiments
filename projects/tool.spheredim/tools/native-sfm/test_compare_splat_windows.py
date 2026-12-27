import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from compare_splat_windows import compare, compare_pixels


class WindowTests(unittest.TestCase):
    def setUp(self):
        self.ref = np.zeros((128, 256, 3), dtype=np.uint8)
        self.mask = np.full((128, 256), 255, dtype=np.uint8)

    def test_equal_source_errors_can_hide_a_jump(self):
        ref = self.ref + 100
        row = compare_pixels(ref, ref - 10, ref + 10, self.mask)
        self.assertEqual(row["left"], row["right"])
        self.assertAlmostEqual(row["left"]["rgb_mse"], 100, places=3)
        self.assertIsNone(row["left"]["edge_f1_2px"])
        self.assertAlmostEqual(row["switch"]["rgb_mae"], 20, places=4)
        self.assertAlmostEqual(row["switch"]["rgb_rmse"], 20, places=4)
        self.assertAlmostEqual(row["switch"]["fraction_above_16"], 1, places=5)

    def test_invalid_area_cannot_count_as_a_jump(self):
        self.ref[:, 110:140] = 245
        changed = self.ref.copy()
        changed[:, :65] = 128
        self.mask[:, :65] = 0
        row = compare_pixels(self.ref, self.ref, changed, self.mask)
        self.assertEqual(row["switch"]["rgb_rmse"], 0)
        self.assertEqual(row["right"]["edge_mse"], 0)
        self.assertAlmostEqual(row["right"]["edge_f1_2px"], 1)
        with self.assertRaisesRegex(ValueError, "valid pixels"):
            compare_pixels(self.ref, self.ref, changed, 0*self.mask)

    def test_missed_edges_and_mismatched_references(self):
        self.ref[:, 100:150] = 255
        self.assertEqual(compare_pixels(self.ref, self.ref, self.ref*0, self.mask)["right"]["edge_f1_2px"], 0)
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            for i in [0, 2]:
                for kind, im in [("gt", self.ref), ("render", self.ref), ("mask", self.mask)]:
                    self.assertTrue(cv2.imwrite(str(root / f"eval-{kind}-{i:05}.png"), im))
            self.assertEqual(compare(root, root, [(0, 2)])[0]["indices"], [0, 2])
            with self.assertRaises(ValueError):
                compare(root, root, [(0, 2), (0, 2)])
            for kind, im in [("gt", self.ref), ("mask", self.mask)]:
                name = str(root / f"eval-{kind}-00002.png")
                self.assertTrue(cv2.imwrite(name, 255-im))
                with self.assertRaisesRegex(ValueError, "Different"):
                    compare(root, root, [(0, 2)])
                self.assertTrue(cv2.imwrite(name, im))
