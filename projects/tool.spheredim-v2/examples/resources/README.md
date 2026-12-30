# Share artifacts across projects

[provider.py](provider.py) registers once with SphereDim. Every project on that server can then read the resources in [artifacts.json](artifacts.json). This example shares a point cloud and its camera positions. It needs Python 3.10 or later on Linux or macOS.

Run the commands from `projects/tool.spheredim-v2` after [initializing the walk demo](../../README.md#open-the-scene). Stop the demo viewer if it still occupies port 5189. The commands below start the API alone. To browse the same project, run `.local/bin/spheredim-viewer --server http://127.0.0.1:5189` and open [the viewer](http://127.0.0.1:5190/).

1. Create a private registration token once, then start SphereDim. Keep the token outside the project and reuse it when restarting the server.

   ```sh
   (umask 077 && openssl rand -hex 32 > .local/artifact-token)
   .local/bin/spheredim serve .local/demo --artifact-token-file .local/artifact-token
   ```

2. In another terminal, start the artifact server under the name `survey`.

   ```sh
   python3 examples/resources/provider.py examples/resources/artifacts.json \
     --server http://127.0.0.1:5189 --token-file .local/artifact-token --name survey
   ```

3. In a third terminal, list registered servers and resources, inspect the camera file headers and read the first 21 bytes of the point cloud.

   ```sh
   api=http://127.0.0.1:5189/api
   curl -sS "$api/artifact-servers"
   curl -sS "$api/resources/survey/summary.json"
   curl -I "$api/resources/survey/poses.json"
   curl -i --range 0-20 "$api/resources/survey/points.ply"
   ```

Look for `survey` in the server list, `application/json` on the camera file and `206 Partial Content` on the PLY response. Request `summary.json?path=points.ply&chunk=4096` to calculate how many 4 KiB requests the point cloud needs. The sample contains 61,361 bytes and takes 15 requests.

The registration token stays with the two servers. Anyone who can reach SphereDim can read the published resources. Press Ctrl+C to unregister the provider. If it crashes, its registration expires within 30 seconds.

## Change what the server shares

Each manifest key is a public resource path under `/api/resources/survey/`. The provider resolves `file` relative to the manifest. Set `contentType` to override the MIME type inferred from the public path. The key `summary.json` is reserved.

To expose one uncompressed ZIP or USDZ entry, add an item like this to the manifest using your own file and entry names.

```json
{
  "models/house.usdc": {
    "file": "scene.usdz",
    "entry": "meshes/house.usdc"
  }
}
```

Byte ranges start at the entry’s first byte. Without `entry`, the provider serves the entire file. To update a running provider, write the complete new manifest to a temporary file in the same directory, then rename it over the original. The next request sees the new set of resources without a new registration.

## Inspect one artifact

The provider advertises each artifact’s inspection URL in the HTTP `Link` header with `rel="describedby"`. You can discover the fields in the PLY header or ask for five camera positions without downloading the point cloud or the entire camera table.

```sh
base=http://127.0.0.1:5189/api/resources/survey
curl -sS "$base/points.ply/inspect"
curl -sS "$base/poses.json/inspect"
curl -sS "$base/poses.json/positions?start=10&count=5"
```

The sample reads the small JSON table locally to answer a slice request. A provider for a large dataset could query an index. SphereDim forwards the request in either case.

To inspect an entire archive, publish it under a key such as `model.usdz` without an `entry` restriction. Fetch `$base/model.usdz/inspect` to list its members. Each unique, unencrypted, uncompressed file has an `href` relative to that inspection URL. Follow the link with a range request to read just those bytes. For example, if the archive contains `maps/wood.png`, this reads its eight-byte signature.

```sh
curl -sS --range 0-7 "$base/model.usdz/member?name=maps%2Fwood.png" | od -tx1
```

These operations belong to the example provider. You can add other queries behind the same registration. Keep public artifact paths distinct from operation paths such as `poses.json/inspect`.

## Share a directory from a NAS

Mount the capture directory on the machine running the provider. Choose a directory whose entire contents you intend to publish. A read-only mount lets you use the same files for [direct worker inputs](../../docs/reference.md#bind-worker-inputs).

```json
{
  "raw": {"directory": "/mnt/captures/shared"},
  "model.usdz": {
    "file": "/mnt/models/house.usdz",
    "artifactType": "io.github.nonlogicaldev.spheredim.v1/UsdPackage"
  }
}
```

Request `$base/raw` to list the immediate children. Request `$base/raw/day1` to list that subdirectory or `$base/raw/day1/scan.zip` to read a file. The provider opens each component relative to the parent directory and skips symbolic links. It serves ordinary files in place, including byte ranges. Directory contents are live. New files become visible to everyone who can reach the server.

On Linux the provider uses [sendfile for file ranges](../../docs/reference.md#stream-bytes-on-linux) when supported. The example keeps the file contents on the mount. It creates no second archive or project copy.

## Query a USD stage

Run the provider with a Python interpreter that can import OpenUSD's `pxr` modules. Declare the trusted USD file explicitly in the manifest as shown above. Nested files under a shared directory support ordinary reads only. The client cannot choose a local stage filename for OpenUSD to compose.

```sh
curl -fsS "$base/model.usdz/stage.usda" -o hierarchy.usda
curl -fsSG "$base/model.usdz/prim.usda" --data-urlencode 'path=/World/House'
curl -fsSG "$base/model.usdz/prim.usda" --data-urlencode 'path=/World/House/Roof' --data-urlencode 'attribute=points'
```

Choose paths from your hierarchy. The first request returns a USDA layer with transforms, extents and payload references to the original package. A client that composes the layer needs to resolve those references relative to its served URL. The second request returns properties of the selected prim with its ancestors' transforms. The last requests just the authored points attribute and the ancestor transforms. All three responses use `model/vnd.usda`.

See [opening a served stage in the viewer](../../docs/techniques/03-usd-scenes.md#open-a-served-stage) for the browser workflow. Without the Python bindings, file and archive reads still work and the two USD query endpoints return HTTP 501.
