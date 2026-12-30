"""Expose the OpenUSD service and its stage layer on an inherited Unix socket."""

import argparse
import threading
import json
import os
import socket
from pathlib import Path

import uvicorn
from connectrpc.code import Code
from connectrpc.errors import ConnectError

from .layers import layer, list_children
from .v1 import usd_pb2 as pb
from .v1.usd_connect import UsdServiceWSGIApplication


def stages(manifest):
    # Only a whole, explicitly named file grants access to USD composition.
    # A directory or an individual ZIP entry never grants access to siblings.
    items = json.loads(manifest.read_bytes())
    if not isinstance(items, dict):
        raise ValueError("Expected a resource manifest")
    files = {}
    for key, item in items.items():
        if not isinstance(item, dict) or not all(p not in ("", ".", "..") for p in key.split("/")):
            raise ValueError("Invalid manifest entry")
        if "directory" in item or "entry" in item:
            continue
        if not isinstance(item.get("file"), str) or not item["file"]:
            raise ValueError("Expected a file")
        path = manifest.parent / item["file"]
        if path.suffix.lower() in (".usd", ".usda", ".usdc", ".usdz"):
            files[key] = path
    return files


class UsdService:
    def __init__(self, manifest: Path):
        stages(manifest)
        self.manifest = manifest
        self.slots = threading.BoundedSemaphore(2)

    def query(self, resource, operation, *args):
        try:
            path = stages(self.manifest).get(resource)
        except (OSError, ValueError) as exc:
            raise ConnectError(Code.UNAVAILABLE, "Manifest unavailable") from exc
        if path is None:
            raise ConnectError(Code.NOT_FOUND, "Unknown resource")
        try:
            with self.slots:
                return operation(path, *args)
        except KeyError as exc:
            raise ConnectError(Code.NOT_FOUND, "Unknown prim or attribute") from exc
        except ValueError as exc:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid selection") from exc
        except OSError as exc:
            raise ConnectError(Code.UNAVAILABLE, "Stage unavailable") from exc

    def list_children(self, request: pb.ListChildrenIn, ctx) -> pb.ListChildrenOut:
        children = self.query(request.resource, list_children, request.path)
        return pb.ListChildrenOut(children=children)

    def get_stage(self, request: pb.GetStageIn, ctx) -> pb.GetStageOut:
        data = self.query(request.resource, layer, request.resource.rsplit("/", 1)[-1])
        return pb.GetStageOut(usda=data)

    def get_prim(self, request: pb.GetPrimIn, ctx) -> pb.GetPrimOut:
        attribute = request.attribute if request.HasField("attribute") else None
        data = self.query(request.resource, layer, request.resource.rsplit("/", 1)[-1],
                          request.path, attribute)
        return pb.GetPrimOut(usda=data)


def application(manifest):
    service = UsdService(manifest)
    rpc = UsdServiceWSGIApplication(service, read_max_bytes=65536)

    def app(environ, start_response):
        method, path = environ["REQUEST_METHOD"], environ["PATH_INFO"]
        if method == "POST":
            return rpc(environ, start_response)
        if method == "HEAD" and path == "/_spheredim/ready":
            start_response("204 No Content", [])
            return []

        # USD resolvers need a layer URL for relative payload references.
        if method not in ("GET", "HEAD") or not path.endswith("/stage.usda"):
            start_response("404 Not Found", [])
            return []
        if environ.get("QUERY_STRING"):
            start_response("400 Bad Request", [])
            return []
        resource = path.removeprefix("/").removesuffix("/stage.usda")
        try:
            data = service.get_stage(pb.GetStageIn(resource=resource), None).usda
        except ConnectError as exc:
            status = {Code.NOT_FOUND: "404 Not Found", Code.INVALID_ARGUMENT: "400 Bad Request"}
            start_response(status.get(exc.code, "503 Service Unavailable"), [])
            return []
        start_response("200 OK", [
            ("Content-Type", "model/vnd.usda"),
            ("Content-Length", str(len(data))),
            ("Cache-Control", "no-store"),
            ("X-SphereDim-Artifact-Type", "io.github.nonlogicaldev.spheredim.v1/UsdStage"),
        ])
        return [data] if method == "GET" else []

    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    fd = os.environ.get("SPHEREDIM_LISTEN_FD", "")
    if not fd.isdecimal() or int(fd) < 3:
        parser.error("Expected SPHEREDIM_LISTEN_FD from the artifact server")
    with socket.socket(fileno=int(fd)) as listener:
        if (listener.family != socket.AF_UNIX or listener.type != socket.SOCK_STREAM
                or not listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)):
            parser.error("Expected a listening Unix stream socket")
        config = uvicorn.Config(application(args.manifest), interface="wsgi", lifespan="off", ws="none",
                                proxy_headers=False, access_log=False, log_level="warning")
        uvicorn.Server(config).run(sockets=[listener])
