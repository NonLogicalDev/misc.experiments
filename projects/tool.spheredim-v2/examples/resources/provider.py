"""Serve a computed summary and byte ranges from one local pipeline artifact."""

import argparse
import http.client
import ipaddress
import json
import os
import re
import signal
import struct
import sys
import threading
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


def region(file, entry):
    if entry is None:
        return 0, os.fstat(file.fileno()).st_size
    with zipfile.ZipFile(file) as archive:
        matches = [item for item in archive.infolist() if item.filename == entry]
        if len(matches) != 1 or matches[0].is_dir():
            raise ValueError("Choose one unique file in the archive")
        item = matches[0]
        if (item.compress_type != zipfile.ZIP_STORED or item.flag_bits & 1
                or item.file_size != item.compress_size):
            raise ValueError("The entry must be uncompressed and unencrypted")
        # Validate the local header, then skip its variable name and extra fields.
        with archive.open(item):
            lengths = os.pread(file.fileno(), 4, item.header_offset + 26)
            name, extra = struct.unpack("<HH", lengths)
            return item.header_offset + 30 + name + extra, item.file_size


def byte_range(header, size):
    """Return a half-open interval for one inclusive HTTP byte range."""
    match = re.fullmatch(r"bytes=([0-9]{0,19})-([0-9]{0,19})", header)
    if not match or not any(match.groups()):
        raise ValueError
    left, right = match.groups()
    start = int(left) if left else max(0, size - int(right))
    end = min(size, int(right) + 1) if left and right else size
    if start >= end:
        raise ValueError
    return start, end


def handler(project, file, entry):
    offset, size = region(file, entry)

    class Resource(BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlsplit(self.path)
            if url.path == f"/{project}/summary.json":
                chunk = parse_qs(url.query, keep_blank_values=True).get("chunk", ["65536"])[0]
                if not re.fullmatch(r"[1-9][0-9]{0,18}", chunk):
                    return self.send_error(400, "Expected a positive chunk size")
                n = int(chunk)
                body = json.dumps({"bytes": size, "chunk": n, "chunks": (size + n - 1) // n})
                data = (body + "\n").encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                if self.command == "GET":
                    self.wfile.write(data)
                return
            if url.path != f"/{project}/data":
                return self.send_error(404)

            start, end = 0, size
            if "Range" in self.headers:
                try:
                    start, end = byte_range(self.headers["Range"], size)
                except ValueError:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{end - 1}/{size}")
            else:
                self.send_response(200)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(end - start))
            self.end_headers()
            if self.command == "HEAD":
                return
            while start < end:
                data = os.pread(file.fileno(), min(65536, end - start), offset + start)
                if not data:
                    break
                self.wfile.write(data)
                start += len(data)

        do_HEAD = do_GET

    return Resource


def loopback(address):
    url = urlsplit(address)
    if (url.scheme != "http" or url.username is not None or url.path not in ("", "/")
            or url.query or url.fragment or not url.hostname):
        raise ValueError("Expected a loopback HTTP server URL")
    host = "127.0.0.1" if url.hostname == "localhost" else url.hostname
    if not ipaddress.ip_address(host).is_loopback or url.port == 0:
        raise ValueError("Registration requires a loopback HTTP server")
    return host, url.port or 80


def register(args, port, stop):
    host, server_port = loopback(args.server)
    token = args.token_file.read_bytes().strip()
    if not re.fullmatch(rb"[!-~]{32,512}", token):
        raise ValueError("Expected a token of 32 to 512 printable ASCII characters without spaces")
    path = f"/projects/{args.project}/api/artifact-servers/{args.name}"
    headers = {"Authorization": "Bearer " + token.decode(), "Content-Type": "application/json"}
    body = json.dumps({"port": port, "instance": uuid.uuid4().hex})

    def request(method):
        # HTTPConnection connects directly and never follows redirects.
        client = http.client.HTTPConnection(host, server_port, timeout=3)
        try:
            client.request(method, path, body=body, headers=headers)
            response = client.getresponse()
            return response.status, response.read(4096) if response.status == 200 else b""
        finally:
            client.close()

    owned = False
    try:
        while not stop.is_set():
            try:
                status, data = request("PUT")
            except (OSError, http.client.HTTPException):
                status = 503
            if status == 409:
                owned = False
                raise ValueError("Another artifact server owns this name. Choose another --name.")
            if status >= 500 or status == 429:
                print("SphereDim unavailable. Retrying in one second.", file=sys.stderr)
                stop.wait(1)
                continue
            if status != 200:
                raise ValueError(f"Registration failed with HTTP {status}")
            if not owned:
                print(f"Registered {args.name} for project {args.project}", flush=True)
                owned = True
            try:
                ttl = json.loads(data)["ttlSeconds"]
                if type(ttl) not in (int, float) or not 0 < ttl <= threading.TIMEOUT_MAX:
                    raise ValueError
            except (KeyError, ValueError, TypeError):
                raise ValueError("Invalid registration response") from None
            stop.wait(ttl / 3)
    finally:
        if owned:
            try:
                status, _ = request("DELETE")
                if status != 204:
                    print(f"Unregistration returned HTTP {status}", file=sys.stderr)
            except (OSError, http.client.HTTPException):
                print("Could not unregister. The lease will expire.", file=sys.stderr)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", help="SphereDim project ID")
    parser.add_argument("file", help="Path to an artifact or archive")
    parser.add_argument("--entry", help="Expose only this stored ZIP or USDZ member")
    parser.add_argument("--server", default="http://127.0.0.1:5189")
    parser.add_argument("--name", default="walk-data", help="Artifact server name")
    parser.add_argument("--token-file", type=Path, required=True)
    parser.add_argument("--port", type=int, default=0, help="Local port (default: automatic)")
    args = parser.parse_args()
    for name in (args.project, args.name):
        if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}", name):
            parser.error("Invalid project ID or artifact server name")
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    try:
        with open(args.file, "rb") as source:
            resource = handler(args.project, source, args.entry)
            with ThreadingHTTPServer(("127.0.0.1", args.port), resource) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    register(args, server.server_port, stop)
                finally:
                    server.shutdown()
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.error(str(error))
