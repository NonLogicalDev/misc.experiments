# Share artifacts across projects

Use one [artifact server](../../cmd/spheredim-artifact-server) to share data with every project on a SphereDim server. This example reads a point cloud and camera poses in place. The files stay where the pipeline wrote them.

## Start the example

Run these commands from the SphereDim v2 directory. Use a new directory for the demo or skip the init command if you already created it.

```sh
go run build.go build --headless
go run build.go addon artifact-files
.local/bin/spheredim init examples/walk .local/demo
.local/bin/spheredim serve .local/demo
```

In another terminal, register the artifact server as `survey`. A graph can now refer to the point cloud as `resource:survey/points.ply`.

```sh
.local/bin/spheredim-artifact-server examples/resources/server.json --id survey
```

Both commands default to loopback. To serve data from another machine on a trusted network, [set `--server` and `--listen`](../../docs/reference.md#register-the-proxy-with-the-project-api). Use `--force` only when you intend to replace the current `survey` server for every project.

## Inspect one artifact

In a third terminal, check that `survey` appears in the list of registered IDs. Then list the resources, request five camera positions and read the first 21 bytes of the point cloud.

```sh
curl -fsS http://127.0.0.1:5189/api/artifact-servers
base=http://127.0.0.1:5189/api/resources/survey
files=$base/rpc/spheredim.files.v1.FileService
rpc() {
  curl -fsS -H 'Content-Type: application/json' -H 'Connect-Protocol-Version: 1' -d "$2" "$1"
  printf '\n'
}
rpc "$files/ListResources" '{}'
rpc "$files/ReadPositions" '{"path":"poses.json","start":"10","count":"5"}'
curl -fsS -i --range 0-20 "$base/points.ply"
```

The first call lists the two entries in [artifacts.json](artifacts.json). The second returns coordinates. The last request returns HTTP 206 with a byte range. The shell examples use the ProtoJSON encoding of Connect RPC. A generated [FileService](../../addons/artifact-files/proto/spheredim/files/v1/files.proto) client can use binary protobuf with `$base/rpc` as its base URL.

## Choose implementations at startup

[server.json](server.json) starts the file addon. [server-usd.json](server-usd.json) runs both addons against the same manifest. Paths in the command lines are relative to the configuration directory.

- `argv` specifies the executable and its arguments. Only use trusted programs. They run with your account's permissions.
- `services` lists the fully qualified protobuf services that the program handles. A client calls `rpc/<service>/<method>` under the mount.
- `operations` selects file suffixes such as `stage.usda` for GET and HEAD requests. Omit the field for the default reader. Use an empty list for a service that only accepts RPCs.
- `prefix` optionally mounts a program under a path such as `captures/`. The proxy strips that prefix before forwarding. The longest matching mount takes priority. Duplicate routes prevent startup.

A program inherits a listening Unix domain socket through `SPHEREDIM_LISTEN_FD`. Serve HTTP on that socket, answer `HEAD /_spheredim/ready` with HTTP 204 and handle SIGTERM. The proxy registers once all programs are ready. If one exits unexpectedly, it withdraws the registration and stops the others.

Restart the proxy to change routes or executables. To run either addon's tests independently, change to its directory and run `go run build.go test`. The [file addon](../../addons/artifact-files) owns its Go module. The [USD addon](../../addons/artifact-usd) uses uv to install its Python package and locked dependencies.

## Share a directory from a NAS

Mount the directory on the machine running the proxy. Add entries such as these to the manifest. Relative file paths resolve from the manifest's directory. Everyone with access to the API can read the shared files, including new files added later.

```json
{
  "raw": {"directory": "/mnt/captures/shared"},
  "model.usdz": {
    "file": "/mnt/models/house.usdz",
    "artifactType": "io.github.nonlogicaldev.spheredim.v1/UsdPackage"
  }
}
```

On Linux and macOS the file addon skips symbolic links. List a directory or read part of a file with the same commands as before.

```sh
rpc "$files/ListDirectory" '{"path":"raw/day1"}'
curl -fsS --range 0-63 "$base/raw/day1/scan.zip" | od -tx1
rpc "$files/Inspect" '{"path":"model.usdz"}'
```

For a ZIP or USDZ file, `Inspect` returns member names and sizes. A member with an `href` can be read directly under the archive URL. For example, `$base/model.usdz/member?name=maps%2Fwood.png` serves a stored texture. Byte offsets start at the beginning of that member. To expose just one stored member, specify both `file` and `entry` in a manifest entry.

## Query a USD stage

Build the second addon with `go run build.go addon artifact-usd`. Point `model.usdz` at a trusted USD package as above. Restart the proxy with `examples/resources/server-usd.json` in place of `examples/resources/server.json`.

```sh
curl -fsS "$base/model.usdz/stage.usda" | less
usd=$base/rpc/spheredim.usd.v1.UsdService
rpc "$usd/ListChildren" '{"resource":"model.usdz","path":"/"}'
rpc "$usd/GetPrim" '{"resource":"model.usdz","path":"/World/Roof","attribute":"points"}'
```

Use `ListChildren` to walk the hierarchy one level at a time. Choose a mesh path from your stage in place of `/World/Roof`. The stage URL lets USD resolve relative payload references. The [UsdService](../../addons/artifact-usd/proto/artifact_usd/v1/usd.proto) client can request the hierarchy with `GetStage` or one prim with `GetPrim`. Omit `attribute` for the whole prim. Both methods return USDA bytes, which ProtoJSON represents as base64. Only explicitly named USD files are available for composition.

See [Read a layer from an artifact server](../../docs/techniques/03-usd-scenes.md#read-a-layer-from-an-artifact-server) to open the hierarchy in the viewer.
