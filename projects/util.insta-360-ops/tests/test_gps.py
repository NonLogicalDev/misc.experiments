"""Run the CLI on synthetic X5 boxes and a real v3 trailer structure. No camera required."""

import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

from test_doctor import field, ROOT


def atom(tag, payload):
    return struct.pack(">I4s", len(payload) + 8, tag) + payload


def movie(track=False, slot=bytes(24)):
    free = atom(b"free", b"vendor" * 400 + bytes(4096))
    udta = atom(b"udta", atom(b"AMBA", b"camera") + atom(b"nail", b"thumbnail") + free)
    prefix = atom(b"ftyp", b"avc1") + atom(b"mdat", b"frame data") + atom(b"moov", udta)
    meta = field(2, b"Insta360 X5") + field(9, len(prefix) + 8) + field(11, slot) + field(25, bytes(24))
    records = meta + struct.pack("<BBI", 1, 1, len(meta))
    if track:
        records += b"track" + struct.pack("<BBI", 1, 7, 5)
    tail = bytes(32) + struct.pack("<II", len(records) + 72, 3) + b"8db42d694ccc418790edff439fe026bf"
    return prefix + atom(b"inst", records + tail)


class GpsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        subprocess.run([sys.executable, ROOT / "scripts" / "insta360.py", "gps", "--help"],
                       capture_output=True, check=True)
        cls.binary = ROOT / "build" / "target" / "release" / "insta360-ops"

    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        self.file = self.directory / "shot.insv"
        self.file.write_bytes(movie())

    def gps(self, *args, ok=True):
        result = subprocess.run([self.binary, "gps", *args], capture_output=True, text=True)
        if ok:
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)
        self.assertNotEqual(result.returncode, 0)
        return result.stderr

    def test_copy_and_replace(self):
        self.assertIsNone(self.gps("show", self.file)["camera"])
        out = self.directory / "edited"
        target = out / self.file.name
        result = self.gps("set", "--lat", "-11.2", "--lon", "154.3", "--altitude", "-4.5", "--out", out, self.file)
        self.assertEqual(result["camera"], result["standard"])
        self.assertEqual(self.file.read_bytes(), movie())
        first = target.read_bytes()
        self.assertEqual(len(first), len(movie()))
        self.assertTrue(first.startswith(movie()[:movie().index(b"free") - 4]))
        inst = first.index(b"inst")
        expected = movie(slot=struct.pack("<ddd", -11.2, 154.3, -4.5))
        self.assertEqual(first[inst:], expected[inst:])
        self.gps("set", "--lat", "1", "--lon", "2", "--out", out, self.file, ok=False)
        self.assertEqual(target.read_bytes(), first)
        self.gps("set", "--lat", "45", "--lon", "-45", "--in-place", target)
        backup = target.with_suffix(".insv.bak")
        self.assertEqual(backup.read_bytes(), first)
        result = self.gps("show", target)
        self.assertEqual(result["camera"], {"latitude": 45, "longitude": -45, "altitude": -4.5})
        self.assertEqual(result["camera"], result["standard"])
        self.gps("set", "--lat", "1", "--lon", "2", "--in-place", target, ok=False)
        self.assertEqual(backup.read_bytes(), first)
        self.assertEqual(self.gps("show", target), result)

    def test_reject_ambiguous_or_unsafe_edits(self):
        for data in (movie(track=True), movie(slot=bytes(23)), movie()[:-1]):
            self.file.write_bytes(data)
            self.gps("set", "--lat", "1", "--lon", "2", "--in-place", self.file, ok=False)
            self.assertEqual(self.file.read_bytes(), data)
            self.assertEqual(list(self.directory.iterdir()), [self.file])
        self.file.write_bytes(movie())
        for arguments in ([], ["--out", self.directory, "--in-place"]):
            self.gps("set", "--lat", "1", "--lon", "2", *arguments, self.file, ok=False)
        for value in ("nan", "-91", "91"):
            self.gps("set", "--lat", value, "--lon", "2", "--in-place", self.file, ok=False)
        self.assertEqual(self.file.read_bytes(), movie())

    def test_indexed_directories(self):
        root = self.directory / "DCIM"
        root.mkdir()
        indexed = self.file.rename(root / "shot.insv")
        args = ("set", "--lat", "1", "--lon", "2")
        self.gps(*args, "--in-place", indexed, ok=False)
        self.gps(*args, "--out", root / "nested", indexed, ok=False)
        self.assertEqual(list(root.iterdir()), [indexed])
        self.assertEqual(indexed.read_bytes(), movie())
        self.gps(*args, "--out", self.directory / "copy", indexed)
        self.assertEqual(indexed.read_bytes(), movie())
