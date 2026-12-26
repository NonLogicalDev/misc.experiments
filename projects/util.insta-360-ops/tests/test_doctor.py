import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
HEAD = "VID_20260702_004057_00_055.insv"
PROXY = "LRV_20260702_004057_01_055.lrv"
PHOTO = "IMG_20260702_004057_00_057.jpg"
CONTAINER = b"\x00\x00\x00\x08ftyp"


def varint(value):
    data = bytearray()
    while value > 127:
        data.append((value & 127) | 128)
        value >>= 7
    data.append(value)
    return bytes(data)


def field(tag, value):
    if isinstance(value, int):
        return varint(tag * 8) + varint(value)
    return varint(tag * 8 + 2) + varint(len(value)) + value


def path(name):
    return f"/DCIM/Camera01/{name}".encode()


def metadata(ordinal=0, camera=b"Camera", photo=False):
    group = field(1, 3 if photo else 6) + field(2, ordinal) + field(3, b"" if photo else path(HEAD))
    return (field(1, camera) + field(2, b"Insta360 X5") + field(7, 20260702004057)
            + field(9, len(CONTAINER)) + field(10, 0 if photo else 30) + field(26, group))


def media(meta, photo=False):
    record = meta + struct.pack("<BBI", 1, 1, len(meta))
    tail = bytes(32) + struct.pack("<II", len(record) + 72, 3) + b"8db42d694ccc418790edff439fe026bf"
    return (b"\xff\xd8" + bytes(6) if photo else CONTAINER) + record + tail


def row(name, meta):
    return field(1, field(1, path(name)) + field(2, meta))


def edit(name, duration=30000, photo=False):
    summary = (field(1, 1782981657000) + field(2, duration) + field(3, 3 if photo else 6)
               + field(4, 1 if photo else 2) + field(5, 0))
    return field(1, field(1, path(name)) + field(5, summary))


class DoctorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        subprocess.run([sys.executable, ROOT / "scripts" / "insta360.py", "doctor", "--help"],
                       capture_output=True, check=True)
        cls.binary = ROOT / "build" / "target" / "release" / "insta360-ops"

    def setUp(self):
        directory = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name) / "DCIM"
        self.camera = self.root / "Camera01"
        self.camera.mkdir(parents=True)
        self.info = self.root / "fileinfo_list.list"
        self.edit = self.root / ".editinfo_list.list"
        self.info.write_bytes(row(HEAD, metadata()))
        self.edit.write_bytes(edit(HEAD))
        (self.camera / HEAD).write_bytes(media(metadata()))
        (self.camera / PROXY).write_bytes(media(metadata(1)))

    def check(self, *codes):
        def contents():
            return {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

        before = contents()
        result = subprocess.run([self.binary, "doctor", self.root, "--json"], capture_output=True)
        self.assertEqual(before, contents())
        self.assertEqual(result.returncode, int(bool(codes)), (result.stdout, result.stderr))
        data = json.loads(result.stdout)
        self.assertEqual({e["code"] for e in data["errors"]}, set(codes), data)
        return data

    def test_matching_indexes_skip_appledouble_and_accept_empty_photo_group(self):
        (self.camera / ("._" + HEAD)).write_bytes(b"not a video")
        (self.camera / PHOTO).write_bytes(media(metadata(photo=True), photo=True))
        self.info.write_bytes(self.info.read_bytes() + row(PHOTO, metadata(photo=True)))
        self.edit.write_bytes(self.edit.read_bytes() + edit(PHOTO, 0, photo=True))
        report = self.check()
        self.assertEqual(report["matching_metadata"], 2)
        self.assertEqual(report["paired"], 1)
        self.assertEqual(len(report["ignored_hidden_files"]), 1)

    def test_split_segments_use_one_group_and_separate_proxies(self):
        tail = HEAD.replace("055", "056")
        (self.camera / tail).write_bytes(media(metadata(2)))
        (self.camera / PROXY.replace("055", "056")).write_bytes(media(metadata(3)))
        self.info.write_bytes(self.info.read_bytes() + row(tail, metadata(2)))
        self.edit.write_bytes(edit(tail))
        report = self.check()
        self.assertEqual(report["paired"], 2)
        self.assertEqual(report["warnings"][0]["code"], "split_edit_gap")

    def test_missing_proxy(self):
        (self.camera / PROXY).unlink()
        self.check("missing_proxy")

    def test_missing_primary(self):
        (self.camera / HEAD).unlink()
        self.check("orphan_proxy", "stale_entry")

    def test_extra_original(self):
        (self.camera / PHOTO).write_bytes(media(metadata(photo=True), photo=True))
        self.check("missing_edit", "unindexed_original")

    def test_index_proxy_and_edit_content_mismatch(self):
        self.info.write_bytes(row(HEAD, metadata(camera=b"Other")))
        (self.camera / PROXY).write_bytes(media(metadata(3)))
        self.edit.write_bytes(edit(HEAD, 12000))
        self.check("proxy_mismatch", "metadata_mismatch", "edit_mismatch")

    def test_bad_trailer_and_truncated_index(self):
        (self.camera / HEAD).write_bytes(CONTAINER + bytes(72))
        self.info.write_bytes(b"\x0a\xff")
        self.check("invalid_media", "unreadable_catalog")

    def test_cross_directory_catalog_row_and_duplicate(self):
        self.info.write_bytes(self.info.read_bytes() * 2 + row("../../elsewhere", metadata()))
        self.assertEqual(len(self.check("invalid_row")["errors"]), 2)
