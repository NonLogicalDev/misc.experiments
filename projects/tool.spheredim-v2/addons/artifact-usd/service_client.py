import http.client
import json
import os
import socket
import subprocess
import shutil
import signal
from pathlib import Path

from artifact_usd.v1 import usd_pb2


class ServiceProcess:
    """Run the installed command on a listener owned by the test client."""

    def start_service(self, root, resources):
        self.manifest = root / "resources.json"
        self.manifest.write_text(json.dumps(resources))
        self.address = str(root / "listener")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
            listener.bind(self.address)
            listener.listen()
            fd = listener.fileno()
            process = subprocess.Popen(
                [shutil.which("artifact-usd"), self.manifest],
                env={**os.environ, "SPHEREDIM_LISTEN_FD": str(fd)}, pass_fds=(fd,),
                stderr=subprocess.PIPE, text=True)

        self.addCleanup(self.stop_service, process)

    def stop_service(self, process):
        process.terminate()
        try:
            _, errors = process.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate()
            raise
        # Uvicorn re-raises the original signal after draining its connections.
        self.assertIn(process.returncode, (0, -signal.SIGTERM), errors)
        self.assertTrue(Path(self.address).exists(), "Only the proxy should remove the socket")

    def read(self, path, status=200, method="GET", body=None):
        client = http.client.HTTPConnection("proxy")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(10)
            sock.connect(self.address)
            client.sock = sock
            client.request(method, path, body=body, headers={"Content-Type": "application/proto", "Connect-Protocol-Version": "1"})
            with client.getresponse() as response:
                self.assertEqual(response.status, status, path)
                if status == 200:
                    mime = "application/proto" if method == "POST" else "model/vnd.usda"
                    self.assertEqual(response.headers["Content-Type"], mime)
                    if method == "GET":
                        self.assertEqual(response.headers["X-SphereDim-Artifact-Type"],
                                     "io.github.nonlogicaldev.spheredim.v1/UsdStage")
                return response.read()

    def get_stage(self, resource):
        message = usd_pb2.GetStageIn(resource=resource)
        response = self.read("/spheredim.usd.v1.UsdService/GetStage", method="POST",
                             body=message.SerializeToString())
        return usd_pb2.GetStageOut.FromString(response).usda

    def get_prim(self, resource, path, attribute=None, status=200):
        message = usd_pb2.GetPrimIn(resource=resource, path=path, attribute=attribute)
        response = self.read("/spheredim.usd.v1.UsdService/GetPrim", status, "POST",
                             message.SerializeToString())
        if status == 200:
            return usd_pb2.GetPrimOut.FromString(response).usda

    def list_children(self, resource, path, status=200):
        message = usd_pb2.ListChildrenIn(resource=resource, path=path)
        response = self.read("/spheredim.usd.v1.UsdService/ListChildren", status, "POST",
                             message.SerializeToString())
        if status == 200:
            return usd_pb2.ListChildrenOut.FromString(response).children
