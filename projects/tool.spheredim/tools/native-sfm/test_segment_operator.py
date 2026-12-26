import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

import numpy as np

from segment_operator import infer, operator_cutout, project_keep, run, sensor_crops, unpack


class MaskTest(unittest.TestCase):
    def test_projection_rejects_invalid_or_masked_subpixels(self):
        cut = np.zeros((1440, 1440), np.uint8)
        cut[10, 20] = 255
        xy = np.zeros((2, 8, 2), np.float32)
        xy[1, 3] = [40.5, 20.5]
        xy[0, 7] = [-5, 1]
        support = np.ones((2, 8), bool)
        support[1, 4] = False
        np.testing.assert_array_equal(project_keep(cut, xy, support),
                                      [[True, False, False, False]])

    def test_reversible_sensor_layout(self):
        pair = np.zeros((1440, 2880, 3), np.uint8)
        pair[770, 345] = 7
        pair[991, 1440 + 735] = 42
        strip = sensor_crops(pair)
        self.assertEqual(strip[991 - 624, 735 - 240, 0], 42)
        self.assertEqual(strip[760 + 1383 - 770, 1199 - 345, 0], 7)
        np.testing.assert_array_equal(unpack(strip[:, :, 0]),
                                      np.stack(np.split(pair[:, :, 0], 2, axis=1)))

    def test_empty_and_off_axis_fail_closed(self):
        for bystander in [False, True]:
            score = np.zeros((1520, 960), np.uint8)
            if bystander:
                score[:600, :200] = 255
            cut, fallback = operator_cutout(score)
            self.assertTrue(fallback)
            self.assertTrue(cut[:, 1200, 720].all())
            self.assertFalse(cut[:, 450, 720].any())

    def test_margin_and_holes(self):
        score = np.zeros((1520, 960), np.uint8)
        score[330:805, 370:570] = 200
        score[370:420, 420:480] = 0
        narrow, fallback = operator_cutout(score, margin=0)
        self.assertFalse(fallback)
        self.assertEqual(narrow[1, 624 + 400, 240 + 450], 1)
        wide, _ = operator_cutout(score, margin=14)
        self.assertTrue(np.all(narrow <= wide))
        self.assertGreater(wide.sum(), narrow.sum())
        self.assertTrue(set(np.unique(wide)) == {0, 1})

    def test_truncated_result(self):
        proc = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b'\x01\0\0\0\x01\0\0\0'))
        with self.assertRaises(ValueError):
            infer(proc, np.zeros((32, 32, 3), np.uint8))

    def test_bad_inputs_do_not_launch_decoder(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "output"
            for frames in [[], [1, 1], [2, 1], [False], [-1], [1.2]]:
                with self.assertRaises(ValueError):
                    run(Path("unused"), Path("unused"), dest, frames)
            self.assertFalse(dest.exists())


if __name__ == "__main__":
    unittest.main()
