import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from sample_space_analysis.__main__ import load_request, main, project, verify_fingerprint


class ContractTest(unittest.TestCase):
    def write(self, value):
        handle = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", delete=False)
        with handle:
            json.dump(value, handle)
        self.addCleanup(os.unlink, handle.name)
        return handle.name

    def test_manifest_accepts_absolute_paths_and_unique_ids(self):
        data = [{"id": "one", "path": "/tmp/a.wav"}]
        self.assertEqual(load_request(self.write({"samples": data})), data)

    def test_manifest_rejects_ambiguous_or_relative_entries(self):
        for data in ([{"id": "x", "path": "relative.wav"}], [{"id": "x", "path": "/a"}, {"id": "x", "path": "/b"}], [{"id": "", "path": "/a"}]):
            with self.subTest(data=data), self.assertRaises(ValueError):
                load_request(self.write({"samples": data}))

    def test_fingerprint_checks_file_content(self):
        path = self.write({"sample": 1})
        digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
        verify_fingerprint(path, digest)
        with self.assertRaises(ValueError):
            verify_fingerprint(path, "0" * 64)

    def test_malformed_fingerprint_is_rejected(self):
        with self.assertRaises(ValueError):
            load_request(self.write({"samples": [{"id": "x", "path": "/a", "fingerprint": "wrong"}]}))

    def test_too_few_points_have_no_fake_projection(self):
        self.assertIsNone(project([[1, 0], [0, 1]], None, None))

    def test_failed_request_does_not_replace_existing_output(self):
        request = self.write({"samples": [{"id": "x", "path": "relative"}]})
        output = self.write({"old": True})
        with mock.patch("sys.stderr"):
            result = main(["--input", request, "--output", output, "--model", "/tmp"])
        self.assertEqual(result, 1)
        self.assertEqual(json.loads(Path(output).read_text()), {"old": True})


if __name__ == "__main__":
    unittest.main()
