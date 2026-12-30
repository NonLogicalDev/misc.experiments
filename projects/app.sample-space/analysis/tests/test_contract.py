import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import io
from unittest import mock

from sample_space_analysis.__main__ import embed_file, load_request, main, project, read_audio, verify_fingerprint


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

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is required for AAC fixture")
    def test_m4a_fallback_decodes_without_modifying_source(self):
        import numpy as np
        import soundfile as sf
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tone.m4a"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "sine=frequency=440:sample_rate=44100:duration=0.25",
                            "-c:a", "aac", "-y", str(path)], check=True)
            before = hashlib.sha256(path.read_bytes()).digest()
            audio, sample_rate = read_audio(path, np, sf)
            self.assertEqual(sample_rate, 48000)
            self.assertEqual(audio.shape[1], 1)
            self.assertGreater(len(audio), 10000)
            self.assertTrue(np.isfinite(audio).all())
            self.assertGreater(np.max(np.abs(audio)), 0.01)
            self.assertEqual(hashlib.sha256(path.read_bytes()).digest(), before)
            with mock.patch("sample_space_analysis.__main__.MAX_DECODED_BYTES", 4096):
                with self.assertRaisesRegex(ValueError, "exceeds"):
                    read_audio(path, np, sf)

    def test_primary_decoder_rejects_large_decompressed_audio(self):
        import numpy as np
        import soundfile as sf
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "large.flac"
            sf.write(path, np.zeros((4096, 2), dtype=np.float32), 48000)
            before = hashlib.sha256(path.read_bytes()).digest()
            with mock.patch("sample_space_analysis.__main__.MAX_DECODED_BYTES", 4096):
                with self.assertRaisesRegex(ValueError, "exceeds"):
                    read_audio(path, np, sf)
            self.assertEqual(hashlib.sha256(path.read_bytes()).digest(), before)

    def test_resampling_cannot_expand_past_limit(self):
        import numpy as np
        import soundfile as sf
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "low-rate.wav"
            sf.write(path, np.zeros(8000, dtype=np.float32), 8000)
            with mock.patch("sample_space_analysis.__main__.MAX_DECODED_BYTES", 40000):
                with self.assertRaisesRegex(ValueError, "resampled audio exceeds"):
                    embed_file(path, None, None, np, None, None, sf)

    def test_exact_duplicates_reuse_inference_and_emit_separate_checkpoints(self):
        from transformers import ClapModel, ClapProcessor
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            a, b = folder / "a.wav", folder / "b.wav"
            a.write_bytes(b"identical source bytes")
            b.write_bytes(a.read_bytes())
            fingerprint = hashlib.sha256(a.read_bytes()).hexdigest()
            request = folder / "input.json"
            request.write_text(json.dumps({"samples": [
                {"id": "a", "path": str(a), "fingerprint": fingerprint},
                {"id": "b", "path": str(b), "fingerprint": fingerprint},
            ]}), encoding="utf-8")
            output = folder / "output.json"
            stderr = io.StringIO()
            vector = [1.0] + [0.0] * 511
            with mock.patch.object(ClapModel, "from_pretrained", return_value=mock.Mock()), \
                 mock.patch.object(ClapProcessor, "from_pretrained", return_value=mock.Mock()), \
                 mock.patch("sample_space_analysis.__main__.embed_file", return_value=(vector, 1)) as infer, \
                 mock.patch("sys.stderr", stderr):
                self.assertEqual(main(["--input", str(request), "--output", str(output), "--model", directory]), 0)
            self.assertEqual(infer.call_count, 1)
            result = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual([item["windows"] for item in result["samples"]], [1, 0])
            self.assertEqual(result["samples"][0]["embedding"], result["samples"][1]["embedding"])
            self.assertEqual(stderr.getvalue().count("SAMPLE_SPACE_EMBEDDING "), 2)
            # A cached twin later in the manifest is also reusable before its
            # position in the iteration; the model need not be loaded at all.
            request.write_text(json.dumps({"samples": [
                {"id": "a", "path": str(a), "fingerprint": fingerprint},
                {"id": "b", "path": str(b), "fingerprint": fingerprint, "embedding": vector},
            ]}), encoding="utf-8")
            with mock.patch.object(ClapModel, "from_pretrained") as load_model, \
                 mock.patch("sample_space_analysis.__main__.embed_file") as infer, \
                 mock.patch("sys.stderr", io.StringIO()):
                self.assertEqual(main(["--input", str(request), "--output", str(output), "--model", directory]), 0)
            infer.assert_not_called()
            load_model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
