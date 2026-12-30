"""Run with python3 -m unittest discover -s examples/resources."""

import errno
import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import zipfile
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urljoin
from urllib.request import ProxyHandler, Request, build_opener

from provider import NS, handler, read_manifest, send_region


class ArtifactQueries(unittest.TestCase):
    def test_discover_query_and_stream(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / "artifacts.json"
            track = {"positions": [[1, 2, 3], [4, 5, 6]]}
            (root / "track.json").write_text(json.dumps(track))
            files = {"path/poses.json": {"file": "track.json"}}
            manifest.write_text(json.dumps(files))
            serve = handler(manifest)
            serve.log_message = lambda *_: None
            with ThreadingHTTPServer(("127.0.0.1", 0), serve) as server:
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                try:
                    base = f"http://127.0.0.1:{server.server_port}/"
                    client = build_opener(ProxyHandler({}))

                    def read(path, **headers):
                        req = Request(urljoin(base, path), headers=headers)
                        with client.open(req, timeout=3) as response:
                            return response.headers, response.read()

                    def rejected(path, status):
                        with self.assertRaises(HTTPError) as failure:
                            read(path)
                        failure.exception.close()
                        self.assertEqual(failure.exception.code, status)

                    headers, _ = read("path/poses.json")
                    self.assertIn('rel="describedby"', headers["Link"])
                    info = "path/poses.json/inspect"
                    self.assertEqual(json.loads(read(info)[1])["positions"], 2)
                    query = urljoin(info, "positions?start=1&count=1")
                    self.assertEqual(json.loads(read(query)[1])["positions"], [[4, 5, 6]])
                    rejected("path/poses.json/positions?start=-1", 400)
                    rejected("model.usdz/inspect", 404)

                    with zipfile.ZipFile(root / "archive", "w") as package:
                        package.writestr("A & B/image.png", b"abcdef")
                        package.writestr("other", b"secret")
                        package.writestr("compressed", b"value", zipfile.ZIP_DEFLATED)
                    files["model.usdz"] = {"file": "archive"}
                    files["one.zip"] = {"file": "archive", "entry": "A & B/image.png"}
                    (root / "next").write_text(json.dumps(files))
                    (root / "next").replace(manifest)
                    index = "model.usdz/inspect"
                    rows = json.loads(read(index)[1])["members"]
                    self.assertNotIn("href", rows[2])
                    member = urljoin(index, rows[0]["href"])
                    headers, data = read(member, Range="bytes=1-3")
                    self.assertEqual((headers["Content-Range"], data), ("bytes 1-3/6", b"bcd"))
                    self.assertEqual(read(member, Range="bytes=-2")[1], b"ef")
                    rejected("model.usdz/member?name=compressed", 404)
                    rejected("one.zip/member?name=other", 404)
                    self.assertNotIn("members", json.loads(read("one.zip/inspect")[1]))
                finally:
                    server.shutdown()
                    thread.join()


class ResourceTransfers(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.data = bytes(range(256)) * 1024
        self.scene = self.root / "scene"
        (self.scene / "tiles").mkdir(parents=True)
        self.file = self.scene / "tiles" / "sample.ply"
        self.file.write_bytes(self.data)
        (self.root / "empty").touch()
        with zipfile.ZipFile(self.root / "package", "w") as package:
            package.writestr("before", b"not requested")
            package.writestr("tile", self.data)
            package.writestr("after", b"not requested")
        self.manifest = self.root / "manifest"
        self.manifest.write_text(json.dumps({
            "files": {"directory": "scene"},
            "points": {"file": "scene/tiles/sample.ply", "artifactType": NS + "PointCloud"},
            "empty": {"file": "empty"},
            "tile": {"file": "package", "entry": "tile"},
        }))
        serve = handler(self.manifest)
        serve.log_message = lambda *_: None
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), serve)
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def fetch(self, path, interval=None, method="GET"):
        client = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            client.request(method, "/" + path, headers={"Range": interval} if interval else {})
            with client.getresponse() as response:
                return response.status, response.headers, response.read()
        finally:
            client.close()

    def test_directory_listing_and_reads_refuse_links_and_traversal(self):
        (self.scene / "link").symlink_to(self.root, target_is_directory=True)
        (self.scene / "tiles" / "link").symlink_to(self.manifest)
        status, headers, body = self.fetch("files")
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-SphereDim-Artifact-Type"], NS + "Directory")
        self.assertEqual(json.loads(body)["children"], [{"name": "tiles", "directory": True}])
        _, _, body = self.fetch("files/tiles")
        self.assertEqual([row["name"] for row in json.loads(body)["children"]], ["sample.ply"])
        for path in ("files/link/manifest", "files/tiles/link", "files/%2e%2e/manifest"):
            self.assertEqual(self.fetch(path)[0], 404)
        self.assertEqual(self.fetch("files/tiles/sample.ply", "bytes=-5")[2], self.data[-5:])
        self.assertEqual(self.fetch("summary.json?path=files")[0], 400)

    def test_range_boundaries_and_headers(self):
        for key in ("tile", "points", "files/tiles/sample.ply"):
            status, headers, data = self.fetch(key, "bytes=262140-999999")
            self.assertEqual((status, headers["Content-Range"], data),
                             (206, "bytes 262140-262143/262144", self.data[-4:]))
            status, headers, data = self.fetch(key, "bytes=32-", "HEAD")
            self.assertEqual((status, headers["Content-Length"], data), (206, "262112", b""))
            for interval in ("bytes=-0", "bytes=262144-", "bytes=3-1", "bytes=3-5,9-10"):
                status, headers, data = self.fetch(key, interval)
                self.assertEqual((status, headers["Content-Range"], data), (416, "bytes */262144", b""))
        self.assertEqual(self.fetch("points")[1]["X-SphereDim-Artifact-Type"], NS + "PointCloud")
        self.assertEqual(self.fetch("empty")[2], b"")
        self.assertEqual(self.fetch("empty", "bytes=0-")[0], 416)

    def test_wrapped_connections_use_bounded_pread(self):
        output = io.BytesIO()
        with self.file.open("rb") as file, patch("os.pread", wraps=os.pread) as read:
            send_region(object(), output, file.fileno(), 123, 130000)
            self.assertEqual(output.getvalue(), self.data[123:130123])
            self.assertGreaterEqual(read.call_count, 2)
            self.assertTrue(all(call.args[1] <= 65536 for call in read.call_args_list))

    @unittest.skipUnless(sys.platform == "linux" and hasattr(os, "sendfile"), "Linux sendfile")
    def test_real_sendfile_ranges_and_partial_fallback(self):
        sendfile = os.sendfile
        with patch("os.sendfile", wraps=sendfile) as send, patch("os.pread", wraps=os.pread) as read:
            self.fetch("points", "bytes=40-59", "HEAD")
            self.fetch("empty")
            send.assert_not_called()
            self.assertEqual(self.fetch("points", "bytes=40-59")[2], self.data[40:60])
            self.assertEqual(send.call_args.args[2:], (40, 20))
            send.reset_mock()
            limit = 8 * 1024 * 1024
            os.truncate(self.root / "empty", limit + 29)
            self.assertEqual(len(self.fetch("empty")[2]), limit + 29)
            self.assertGreaterEqual(send.call_count, 2)
            self.assertTrue(all(0 < call.args[3] <= limit for call in send.call_args_list))
            read.assert_not_called()

        calls = []

        def partial(out_fd, in_fd, offset, count):
            calls.append((offset, count))
            if len(calls) == 1:
                raise InterruptedError
            if len(calls) == 2:
                return sendfile(out_fd, in_fd, offset, 17)
            raise OSError(errno.EOPNOTSUPP, "unsupported")

        with patch("os.sendfile", side_effect=partial):
            self.assertEqual(self.fetch("tile", "bytes=9-150008")[2], self.data[9:150009])
        first = calls[0][0]
        self.assertGreater(first, 9)
        self.assertEqual(calls, [(first, 150000), (first, 150000), (first + 17, 149983)])
        with patch("os.sendfile", side_effect=OSError(errno.EINVAL, "unsupported")):
            self.assertEqual(self.fetch("points")[2], self.data)

    @unittest.skipUnless(sys.platform == "linux" and hasattr(os, "sendfile"), "Linux sendfile")
    def test_disconnect_and_truncation_never_append_an_http_error(self):
        sendfile = os.sendfile
        for outcome in (BrokenPipeError(), 0, OSError(errno.EINVAL, "fallback")):
            def stop(out_fd, in_fd, offset, count):
                if not offset:
                    return sendfile(out_fd, in_fd, offset, 7)
                if isinstance(outcome, OSError):
                    raise outcome
                return outcome

            with patch("os.sendfile", side_effect=stop), patch("os.pread", return_value=b""):
                with self.assertRaises(http.client.IncompleteRead) as failure:
                    self.fetch("points")
                self.assertEqual(failure.exception.partial, self.data[:7])

    def test_artifact_type_uses_the_viewer_namespace_rules(self):
        limit = ".".join(["a" * 63] * 3 + ["b" * 61])

        def read(kind):
            self.manifest.write_text(json.dumps({"points": {"file": "example", "artifactType": kind}}))
            with self.manifest.open("rb") as file:
                return read_manifest(file)["points"].artifact_type

        for kind in (limit + "/Type", "org.test-plugin.v1/Mesh_1", "org.x/_A", "org.x/mesh"):
            self.assertEqual(read(kind), kind)
        for kind in (12, "model/ply", "org.Test/Mesh", "org..test/Mesh", "org.test-/Mesh",
                     "org.1test/Mesh", "org.-test/Mesh", "org_test.test/Mesh", "org.test/",
                     "org.test/1Mesh", "org.test/Mesh-2", "org.test/Mesh/Part", "org.test/Mesh ",
                     "org." + "a" * 64 + "/Mesh", "org.test/*", limit + "b/Mesh"):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                read(kind)
