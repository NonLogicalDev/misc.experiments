"""Register one artifact server for the files and archive entries in a manifest."""

import argparse
import errno
import http.client
import ipaddress
import json
import mimetypes
import os
import re
import signal
import socket
import stat
import struct
import sys
import threading
import uuid
import zipfile
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit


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


def send_region(connection, output, fd, offset, count):
    """Write exactly the requested bytes, including ranges inside a ZIP member."""
    # Bypassing a stream wrapper such as TLS would send plaintext on the wire.
    if sys.platform == "linux" and type(connection) is socket.socket and hasattr(os, "sendfile"):
        output.flush()
        while count:
            try:
                sent = os.sendfile(connection.fileno(), fd, offset, min(count, 8 * 1024 * 1024))
            except InterruptedError:
                continue
            except OSError as error:
                if error.errno not in (errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP,
                                       errno.EXDEV, errno.EPERM):
                    raise
                break
            if not sent:
                raise EOFError("File truncated during transfer")
            offset += sent
            count -= sent

    # Resume at the first unsent byte if the filesystem rejected sendfile.
    while count:
        data = os.pread(fd, min(count, 65536), offset)
        if not data:
            raise EOFError("File truncated during transfer")
        output.write(data)
        offset += len(data)
        count -= len(data)


NS = "io.github.nonlogicaldev.spheredim.v1/"
USD_MIME = {".usda": "model/vnd.usda", ".usdc": "model/vnd.usdc",
            ".usdz": "model/vnd.usdz+zip", ".usd": "model/vnd.usd"}


def mime_type(key):
    return USD_MIME.get(Path(key).suffix.lower()) or mimetypes.guess_type(key)[0] or "application/octet-stream"


@dataclass(frozen=True)
class ResourceSpec:
    path: Path
    entry: str | None
    mime: str
    artifact_type: str | None
    directory: bool


def safe_component(value):
    return value not in ("", ".", "..") and not re.search(r"[\\/%?#\x00-\x1f]", value)


def valid_artifact_type(kind):
    if not isinstance(kind, str):
        return False
    namespace, _, name = kind.partition("/")
    labels = namespace.split(".")
    return (len(namespace) <= 253 and len(labels) >= 2
            and all(re.fullmatch(r"[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
            and re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", name) is not None)


def read_manifest(file):
    entries = json.load(file)
    if not isinstance(entries, dict):
        raise ValueError("Expected an object keyed by resource path")
    resources = {}
    for key, item in entries.items():
        if key == "summary.json" or not all(map(safe_component, key.split("/"))):
            raise ValueError("Invalid or reserved resource path")
        if not isinstance(item, dict) or ("file" in item) == ("directory" in item):
            raise ValueError("Each resource needs a file or directory")
        directory = "directory" in item
        local = item["directory" if directory else "file"]
        if not isinstance(local, str) or not local:
            raise ValueError("Expected a local path")
        path = Path(file.name).parent / local
        entry = item.get("entry")
        if entry is not None and (directory or not isinstance(entry, str) or not entry):
            raise ValueError("Expected a named archive entry")
        mime = item.get("contentType", mime_type(key))
        if not isinstance(mime, str) or not re.fullmatch(r"[ -~]+", mime):
            raise ValueError("Invalid content type")
        kind = item.get("artifactType", NS + "Directory" if directory else None)
        if kind is not None and not valid_artifact_type(kind):
            raise ValueError("Expected a reverse DNS namespace and type")
        resources[key] = ResourceSpec(path, entry, mime, kind, directory)
    return resources


def member_info(archive):
    # ZIP entry names are opaque identifiers. Never extract a path to disk.
    names = {}
    for item in archive.infolist():
        if not item.is_dir():
            names[item.filename] = None if item.filename in names else item
    for name, item in names.items():
        row = {"name": name}
        if item is not None:
            row["bytes"] = item.file_size
            if item.compress_type == zipfile.ZIP_STORED and not item.flag_bits & 1:
                row["href"] = "member?" + urlencode({"name": name})
        yield row


def handler(manifest):
    # A pipeline publishes changes by renaming a new manifest over the old one.
    # Keep only metadata between requests. Each read uses one immutable snapshot.
    lock = threading.Lock()
    version = resources = None

    def snapshot():
        nonlocal version, resources
        with lock, manifest.open("rb") as file:
            info = os.fstat(file.fileno())
            current = (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_size)
            if version != current:
                resources = read_manifest(file)
                version = current
            return resources

    snapshot()

    class Resource(BaseHTTPRequestHandler):
        def end_headers(self):
            self.response_started = True
            super().end_headers()

        def do_GET(self):
            self.response_started = False
            url = urlsplit(self.path)
            key = unquote(url.path.removeprefix("/"))
            try:
                items = snapshot()
                query = parse_qs(url.query, keep_blank_values=True)
                if key == "summary.json":
                    return self.summary(items, query)
                if key in items:
                    item = items[key]
                    if item.directory:
                        return self.directory(item, [])
                    with item.path.open("rb") as file:
                        offset, size = region(file, item.entry)
                        return self.serve_bytes(file, offset, size, item.mime, key, item.artifact_type)
                parts = key.split("/")
                for i in range(len(parts) - 1, 0, -1):
                    parent = "/".join(parts[:i])
                    item = items.get(parent)
                    if item and item.directory:
                        return self.directory(item, parts[i:])
                    if item and i == len(parts) - 1:
                        return self.operation(parent, item, parts[-1], query)
                return self.send_error(404)
            except (OSError, EOFError, ValueError, zipfile.BadZipFile):
                if self.response_started:
                    # A second status line would become part of the artifact.
                    self.close_connection = True
                else:
                    self.send_error(503, "Resource unavailable")

        def directory(self, item, parts):
            # Resolve each component against an open directory descriptor.
            # Do not follow links, including a link swapped in during the walk.
            if not all(map(safe_component, parts)):
                return self.send_error(404)
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            fd = os.open(item.path, flags | os.O_DIRECTORY)
            try:
                for i, part in enumerate(parts):
                    try:
                        child = os.open(part, flags | (os.O_DIRECTORY if i + 1 < len(parts) else 0), dir_fd=fd)
                    except OSError:
                        return self.send_error(404)
                    os.close(fd)
                    fd = child
                info = os.fstat(fd)
                if stat.S_ISREG(info.st_mode):
                    with os.fdopen(fd, "rb", closefd=False) as file:
                        return self.serve_bytes(file, 0, info.st_size, mime_type(parts[-1]))
                if not stat.S_ISDIR(info.st_mode):
                    return self.send_error(404)
                children = []
                with os.scandir(fd) as entries:
                    for e in entries:
                        if not safe_component(e.name):
                            continue
                        if e.is_dir(follow_symlinks=False):
                            children.append({"name": e.name, "directory": True})
                        elif e.is_file(follow_symlinks=False):
                            children.append({"name": e.name, "contentType": mime_type(e.name)})
                return self.send_json({"children": sorted(children, key=lambda c: c["name"])},
                                      item.artifact_type if not parts else NS + "Directory")
            finally:
                os.close(fd)

        def operation(self, key, item, operation, query):
            path, entry, mime = item.path, item.entry, item.mime
            if operation in ("stage.usda", "prim.usda") and entry is None and path.suffix.lower() in USD_MIME:
                try:
                    from usd_service import layer
                except ImportError:
                    return self.send_error(501, "Install OpenUSD Python bindings for USD queries")
                try:
                    data = layer(path, operation, query, name=key.rsplit("/", 1)[-1])
                except KeyError:
                    return self.send_error(404, "Unknown prim or property")
                except ValueError:
                    return self.send_error(400, "Invalid USD request")
                return self.send_data(data, USD_MIME[".usda"], NS + "UsdStage")
            with path.open("rb") as file:
                offset, size = region(file, entry)
                info = {"bytes": size, "contentType": mime}
                if item.artifact_type:
                    info["artifactType"] = item.artifact_type
                # A manifest exposing one entry never grants access to its siblings.
                if entry is None and key.lower().endswith((".usdz", ".zip")):
                    if operation == "member":
                        names = query.get("name", [])
                        if len(names) != 1 or not names[0]:
                            return self.send_error(400, "Expected one member name")
                        try:
                            offset, size = region(file, names[0])
                        except ValueError:
                            return self.send_error(404, "No unique stored member with this name")
                        kind = mimetypes.guess_type(names[0])[0] or "application/octet-stream"
                        return self.serve_bytes(file, offset, size, kind)
                    if operation == "inspect":
                        with zipfile.ZipFile(file) as archive:
                            info["members"] = list(member_info(archive))
                elif key.endswith(".json") and operation in ("positions", "inspect"):
                    # This example reads a small JSON table locally. A pipeline can
                    # perform the same query against an indexed store.
                    obj = json.loads(os.pread(file.fileno(), size, offset))
                    rows = obj.get("positions") if isinstance(obj, dict) else None
                    if isinstance(rows, list):
                        info.update(positions=len(rows), query="positions?start=0&count=10")
                        if operation == "positions":
                            start = query.get("start", ["0"])[0]
                            count = query.get("count", ["10"])[0]
                            if not re.fullmatch(r"[0-9]{1,18}", start) or not re.fullmatch(r"[1-9][0-9]{0,8}", count):
                                return self.send_error(400, "Expected a nonnegative start and positive count")
                            start, count = int(start), int(count)
                            return self.send_json({"start": start, "total": len(rows),
                                                   "positions": rows[start:start + count]})
                elif key.endswith(".ply") and operation == "inspect":
                    header = os.pread(file.fileno(), min(size, 65536), offset)
                    if b"end_header" in header:
                        info["header"] = header.split(b"end_header", 1)[0].decode("ascii").splitlines()
                if operation == "inspect":
                    return self.send_json(info)
                self.send_error(404)

        def summary(self, items, query):
            if "path" in query:
                key = query["path"][0]
                if key not in items:
                    return self.send_error(404)
                chunk = query.get("chunk", ["65536"])[0]
                if not re.fullmatch(r"[1-9][0-9]{0,18}", chunk):
                    return self.send_error(400, "Expected a positive chunk size")
                item = items[key]
                if item.directory:
                    return self.send_error(400, "Select a file")
                with item.path.open("rb") as file:
                    _, size = region(file, item.entry)
                n = int(chunk)
                body = {"bytes": size, "chunk": n, "chunks": (size + n - 1) // n}
            else:
                body = {}
                for key, item in items.items():
                    row = body[key] = {}
                    if item.artifact_type:
                        row["artifactType"] = item.artifact_type
                    if item.directory:
                        row["directory"] = True
                        continue
                    with item.path.open("rb") as file:
                        _, size = region(file, item.entry)
                    row.update(bytes=size, contentType=item.mime)
            self.send_json(body)

        def send_json(self, body, kind=None):
            self.send_data((json.dumps(body) + "\n").encode(), "application/json", kind)

        def send_data(self, data, mime, kind):
            self.send_response(200)
            self.send_header("Content-Type", mime)
            if kind:
                self.send_header("X-SphereDim-Artifact-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command == "GET":
                self.wfile.write(data)

        def serve_bytes(self, file, offset, size, mime, key=None, kind=None):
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
            if kind:
                self.send_header("X-SphereDim-Artifact-Type", kind)
            if key is not None:
                target = quote(key.rsplit("/", 1)[-1], safe="")
                self.send_header("Link", f'<{target}/inspect>; rel="describedby"')
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(end - start))
            self.end_headers()
            if self.command == "HEAD":
                return
            send_region(self.connection, self.wfile, file.fileno(), offset + start, end - start)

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
    path = f"/api/artifact-servers/{args.name}"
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
                print(f"Registered {args.name}", flush=True)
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
    parser.add_argument("manifest", type=Path, help="JSON manifest of resource paths")
    parser.add_argument("--server", default="http://127.0.0.1:5189")
    parser.add_argument("--name", default="survey", help="Artifact server name")
    parser.add_argument("--token-file", type=Path, required=True)
    parser.add_argument("--port", type=int, default=0, help="Local port (default: automatic)")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}", args.name):
        parser.error("Invalid artifact server name")
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    try:
        resource = handler(args.manifest)
        with ThreadingHTTPServer(("127.0.0.1", args.port), resource) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                register(args, server.server_port, stop)
            finally:
                server.shutdown()
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.error(str(error))
