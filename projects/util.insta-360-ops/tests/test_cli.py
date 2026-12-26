import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "scripts" / "insta360.py"


def record(kind, payload):
    return payload + struct.pack("<BBI", 0, kind, len(payload))


def trailer(records):
    magic = b"8db42d694ccc418790edff439fe026bf"
    return records + bytes(32) + struct.pack("<II", len(records) + 72, 3) + magic


class CliTest(unittest.TestCase):
    def test_help(self):
        for args in ([], ["--help"]):
            with self.subTest(args=args):
                result = subprocess.run(
                    [sys.executable, CLI, *args], check=True, capture_output=True, text=True
                )
                self.assertIn("Insta360", result.stdout)
                self.assertIn("export", result.stdout)
                self.assertIn("--help", result.stdout)

    def test_extract(self):
        payload = b"raw\x00bytes"
        body = record(3, payload)
        indexed = body + bytes(11) + record(0, struct.pack("<BBII", 3, 0, len(payload), 0))
        for data in (body, indexed):
            with self.subTest(indexed=data == indexed):
                result = self.extract(trailer(data))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, payload)

    def test_reject_invalid_records(self):
        bad_index = record(3, b"012") + record(0, struct.pack("<BBII", 3, 0, 4, 0))
        for data in (bytes(72), trailer(bad_index), trailer(struct.pack("<BBI", 0, 3, 2**32 - 1))):
            result = self.extract(data)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b"")

    def extract(self, data):
        with tempfile.TemporaryDirectory(dir=ROOT / "build") as directory:
            path = Path(directory) / "synthetic.insv"
            path.write_bytes(b"container" + data)
            return subprocess.run([sys.executable, CLI, "extract", path, "3"], capture_output=True)
