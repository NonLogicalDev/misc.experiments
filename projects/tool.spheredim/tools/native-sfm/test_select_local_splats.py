import tempfile
import unittest
from pathlib import Path

import numpy as np

from select_local_splats import read_header, select


class LocalSeedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.source = self.base / "input.ply"
        self.output = self.base / "output.ply"
        self.images = self.base / "images.txt"
        self.images.write_text("1 1 0 0 0 -10 0 0 1 train_a.png\n\n"
                               "2 1 0 0 0 0 0 0 1 eval_b.png\n\n")

    def write(self, rows):
        fields = "x y z scale_0 scale_1 scale_2 opacity f_dc_0".split()
        header = ["ply", "format binary_little_endian 1.0", "comment preserve",
                  f"element vertex {len(rows)}", *[f"property float {k}" for k in fields],
                  "end_header", ""]
        self.source.write_bytes("\n".join(header).encode() + np.array(rows, dtype="<f4").tobytes())

    def test_nearby_visibility_ignores_evaluation_and_preserves_order(self):
        self.write([[0, 0, 0, -2, -2, -2, 1, 11],
                    [8, 0, 0, -2, -2, -2, 1, 22],
                    [9, 0, 0, -2, -2, -2, 1, 33],
                    [9, 0, 0, -2, -2, -2, -10, 44]])
        before = self.source.read_bytes()
        select(self.source, self.base, self.output, 2, chunk=1)
        n, fields, offset = read_header(self.output)
        self.assertEqual(n, 2)
        self.assertIn(b"comment preserve", self.output.read_bytes()[:offset])
        rows = np.fromfile(self.output, "<f4", offset=offset).reshape(n, len(fields))
        self.assertEqual(rows[:, -1].tolist(), [22, 33])
        self.assertEqual(self.source.read_bytes(), before)
        with self.assertRaises(FileExistsError):
            select(self.source, self.base, self.output, 1)

    def test_large_distant_surface_and_deterministic_tie(self):
        self.write([[9, 0, 0, -5, -5, -5, 1, 1],
                    [9, 0, 0, -5, -5, -5, 1, 2],
                    [0, 0, 0, -6, 0, 0, 1, 3]])
        select(self.source, self.base, self.output, 2, chunk=2)
        _, _, offset = read_header(self.output)
        self.assertEqual(np.fromfile(self.output, "<f4", offset=offset)[7::8].tolist(), [1, 3])

    def test_bad_input_does_not_create_seed(self):
        self.write([[0, 0, 0, 0, 0, 0, np.nan, 0]])
        for count in (0, 1, 2):
            with self.assertRaises(ValueError):
                select(self.source, self.base, self.output, count)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
