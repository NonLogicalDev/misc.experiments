import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from compare_splat_bands import compare, measure


class DetailTests(unittest.TestCase):
    def setUp(self):
        self.mask = np.full((96, 192), 255, np.uint8)
        self.ref = np.random.default_rng(7).integers(0, 256, (96, 192, 3), dtype=np.uint8)

    def test_identical_and_displaced(self):
        same = measure(self.ref, self.ref, self.mask)
        moved = measure(self.ref, np.roll(self.ref, 4, axis=1), self.mask)
        for exact, shifted in zip(same, moved):
            self.assertEqual(exact["relative_error"], 0)
            self.assertAlmostEqual(exact["correlation"], 1)
            self.assertAlmostEqual(exact["contrast_ratio"], 1)
            self.assertLess(shifted["correlation"], 0.99)
        self.assertLess(moved[0]["correlation"], moved[-1]["correlation"])

    def test_ignores_masked_colors_even_across_the_wrap(self):
        self.mask[:, :5] = 0
        altered = self.ref.copy()
        altered[:, :5] = 0
        for band in measure(self.ref, altered, self.mask):
            self.assertAlmostEqual(band["relative_error"], 0)
        with self.assertRaises(ValueError):
            measure(self.ref, altered, np.zeros_like(self.mask))

    def test_no_texture_is_undefined(self):
        empty = np.zeros_like(self.ref)
        for band in measure(empty, empty, self.mask):
            self.assertIsNone(band["correlation"])
            self.assertIsNone(band["relative_error"])

    def test_indices_and_source_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index in (0, 4):
                for kind, image in (("gt", self.ref), ("mask", self.mask), ("render", self.ref)):
                    self.assertTrue(cv2.imwrite(str(root / f"eval-{kind}-{index:05d}.png"), image))
            self.assertEqual(compare(root, root, [(4, 0)])["rows"][0]["indices"], [4, 0])
            with self.assertRaises(ValueError):
                compare(root, root, [(4, 0), (4, 4)])
            for kind, image in (("mask", self.mask), ("gt", self.ref)):
                name = str(root / f"eval-{kind}-00000.png")
                self.assertTrue(cv2.imwrite(name, 255-image))
                with self.assertRaisesRegex(ValueError, "Different"):
                    compare(root, root, [(4, 0)])
                self.assertTrue(cv2.imwrite(name, image))


if __name__ == "__main__":
    unittest.main()
