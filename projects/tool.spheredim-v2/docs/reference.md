# SphereDim v2 reference

Start with the [walkthrough](../README.md) to build SphereDim and open the example project. Run commands from `projects/tool.spheredim-v2`.

## Explore a reconstruction

- Open History in Graph to trace checkpoint parents and search by output, number, or local update time. Select a result to see the graph that produced it. Graph revisions also include definitions without a saved run.
- Click any resolved input or output on the card or in the inspector. Its preview opens in a temporary tab. Click the node header to inspect it. The links below the ports open configured viewers. Drag the inspector divider or use the arrow keys to resize it. Double-click to reset it.
- In Graph, zoom with the wheel and drag the background to pan. Hover over a wire to trace its endpoints and see the artifact type. Select an artifact to inspect its location and available previews. Open Logs for the selected attempt. New worker logs include a timestamp for each line.
- In a point cloud, mesh or splat view, move with WASD. Hold Alt with WASD to keep the same height while looking up or down. Use E to rise and Q to descend. Hold Shift or either gamepad bumper to move faster. Press F or the top face button (Xbox Y) to jump to the nearest camera on the active track.
- In the Gaussian splat viewer, toggle **Dots** to inspect the centers of the visible Gaussians as colored points. Paged scans show the current level of detail. Copying the camera link preserves this mode.
- Open **Camera tracks** and choose **Record path**. Move through the area and press the red timer to stop. Drag the timeline to inspect a frame or play the path. **Copy replay link** includes the path in the URL fragment. For a longer path, choose **Save JSON** and share the file. **Open JSON** replays a file on the current model in the same project.
- Drag two fingers on the screen or trackpad to look around from the current position. Pinch to change the field of view in both Overview and Follow track. A mouse wheel does the same. The field of view slider in Camera options spans 1° to 170°.
- In **Follow track**, press D-pad Left or Up for the previous pose, or Right or Down for the next. Hold to repeat. In **Overview**, the D-pad moves the camera.
- Press **X** on the keyboard or Xbox controller, or **Square** on PlayStation, to hide and restore camera poses, the track and any open radar or reference image. If all are off, the first press shows the poses and track. Use Camera options to change the vertical field of view, show the track and adjust the camera cones. Fixed screen size keeps distant cones readable.
- On a phone, enable **Camera options → Virtual joysticks**. The left stick moves the camera and the right stick looks around. Moving leaves Follow track. The viewer remembers the setting in the browser.
- In a mesh or Gaussian splat tab, choose Source to compare results. The URL records the tab and selected source. Overview fits the recorded camera positions with a margin when they are available.
- Select a pose or scrub an ordered track. Snap orientation uses the recorded direction once. Follow orientation applies it at each pose. For a rig, select the lens to follow. Copy view captures the current camera and source selection.
- Open **Radar** beside **Reference** to find nearby cameras looking in the same direction. Your heading points up. Select a number or a row to jump to the recorded view. In Point clouds, the camera overlay and Radar include all visible layers with linked poses. Selecting a camera switches to its source.
- Open Reference to see the source photo. Aligned projects it at the current viewing angle and leaves areas outside the photo empty. Source shows the whole photograph. A change in position can still shift nearby objects because the preview corrects rotation only.

If a wall disappears or nearby objects look doubled, see [Repair a room in a Gaussian splat](techniques/01-local-splat-repair.md). If an object moved between scans, see [Separate two door positions in aligned point clouds](techniques/02-moving-doors.md).

The [reconstruction techniques index](techniques/README.md) links diagnostics for floating Gaussians, surface repair experiments, Blender Cycles training views and the underlying research.

## Build options

Run `go run build.go build` for the CLI, worker, [artifact server](../cmd/spheredim-artifact-server) and [Go viewer launcher](../cmd/spheredim-viewer/main.go). The launcher embeds the browser interface with Graph, Activity and logs. You can copy `.local/bin/spheredim-viewer` to another directory and run `spheredim-viewer PROJECT` there. The project stays on disk.

Use `--headless` to build the CLI, worker and artifact server without the viewer. Build each artifact addon separately with `go run build.go addon artifact-files` or `go run build.go addon artifact-usd`. Each command delegates to the addon's own `build.go`. You can also run `go run build.go build` or `go run build.go test` from the addon's directory.

Choose viewer plugins at build time to view specific kinds of artifacts.

```sh
go run build.go build --plugins=media,points,usd,web
```

| Plugin | What it adds |
| --- | --- |
| `media` | Previews for images, video, text and ZIP archives |
| `points` | A point cloud viewport and camera picker using the [point cloud renderer](../addons/viewer-plugin-point-cloud-renderer) |
| `models` | Meshes, point clouds, Gaussian splats and camera tracks in the model panel |
| `scene` | The scene graph, camera poses, tracks and PLY importers shared by the 3D plugins |
| `usd` | [USD scenes](techniques/03-usd-scenes.md), layer controls and USDA layout export |
| `web` | Panels for web pages and custom viewer interfaces |

The build includes dependencies automatically. For example, `usd` includes `models` and `scene`. To add a plugin, export a named `register` function from `cmd/spheredim-viewer/plugins/<name>/index.tsx`. It can call `registerPanel`, `registerPreview` or `registerNodeViewers` from `../../src`. If it needs the scene graph, put `{"requires":["scene"]}` in a sibling `plugin.json`. Only the local build selects plugin code. Projects describe the panels and inputs they use.

The browser uses WebGL by default. For the optional WebGPU point renderer, install Rust, Cargo and the `wasm32-unknown-unknown` target. With rustup, run `rustup target add wasm32-unknown-unknown`. Then use `go run build.go build --webgpu`. This includes `points`. The mesh and Gaussian panels use Three.js and Spark with WebGL2.

Run `go run build.go test` for Go and browser tests. Add `--webgpu` to build the WebAssembly module and run the Rust library tests. Use `--headless` for Go alone.

For the native GPUI point viewer, run `go run build.go desktop`, then `.local/bin/spheredim view .local/demo`. The native renderer uses Metal on macOS and Vulkan on Linux.

## Connect to a SphereDim server

If SphereDim is already serving projects, give the viewer the server URL. For a server running on the same machine at port 5189, run the following command.

```sh
.local/bin/spheredim-viewer --server http://127.0.0.1:5189
```

Open [the local viewer](http://127.0.0.1:5190/). Select the project name to open the project picker. Each card shows the project ID and an optional [thumbnail from an image or saved camera view](../cmd/spheredim-viewer/tools/thumbnails). The picker calls `ProjectService.ListProjects` and falls back to `/api/projects` on older servers. It refreshes every 30 seconds and when the browser window regains focus. Selecting a project opens `/projects/<id>/`. Use that path to bookmark a specific project.

The launcher serves the interface and plugins you built locally. It forwards read requests for project data and scene features to the configured server. Mount named viewers on the launcher with `--viewer NAME=PATH`. You do not need the project directories on the viewer machine. Connect only to a trusted server. The viewer listens on loopback by default. Anyone who can reach the viewer can read the projects available through it.

To publish several projects from one server, start it with the first directory and repeat `--also` for each additional one.

```sh
.local/bin/spheredim serve /path/to/first --also /path/to/second
```

The default API address is [http://127.0.0.1:5189/api/projects](http://127.0.0.1:5189/api/projects). The server runs without browser files. Open project links such as `/projects/walk/` on the viewer at port 5190. Use `/projects/walk/api/project` on the API server to read the project directly.

## Extend the project

A graph describes the processing steps and their dependencies. Each node represents one step. An attempt records a single run of a node. A successful run creates a checkpoint that links its inputs to its outputs. The project identifies files such as photographs, meshes and reports as artifacts.

- [Project](../proto/spheredim/project/v1) defines resources, checkpoints, artifacts and graphs. Each node can have its own typed settings, executor and viewers. Use dependencies for data flow and links for relationships such as comparisons.
- [Capture](../proto/spheredim/capture/v1/poses.proto) defines a collection of camera poses. Add tracks to order the poses or specify fixed lens transforms once per rig. Ports and artifacts can describe the file format with `mediaType`, its meaning with `contentType` and collection members with `memberMediaTypes`.
- [Compute](../proto/spheredim/compute/v1) describes commands, environments and attempts. The CLI runs one explicitly selected node at a time. Use `graph@revision/node` to disambiguate a name. A downstream node can consume an earlier result by port. After multiple successful runs, pin an artifact in the graph to choose between them.
- [Viewer](../proto/spheredim/viewer/v1) defines layouts, optional panels and scene layers. The default workspace offers Graph and Activity. Nodes can add several views or none. Pin a panel to a checkpoint or let it follow the selection. Link the `modelCamera` channel on two model panels that use the same camera asset to keep a shared track position and heading.
- [ProjectService](../proto/spheredim/rpc/v1/project.proto) lists projects and attempts, reads a project and reports where an artifact lives and what depends on it. [ArtifactRegistry](../proto/spheredim/rpc/v1/registry.proto) manages artifact server registrations. Each addon defines the services for its own data.
- [Browser components](../cmd/spheredim-viewer/src/index.ts) expose the project client, renderer, panel registry and message channels. Register an implementation by its versioned protobuf type. A custom interface can also replace the whole workspace.
- `spheredim add-asset PROJECT FILE --media-type application/json` imports an independent file and prints its content ID. `spheredim add-workspace PROJECT layout.proto.json` appends a workspace revision. The last published workspace opens by default.

The Go tools use the pure-Go SQLite driver and build with `CGO_ENABLED=0`. The project directory stores a SQLite manifest and attempt receipts as binary protobuf. Portable definitions use `*.proto.json`. A leading slash in an Any type URL is sufficient here. The suffix after the last slash identifies the message. Register the descriptor before importing new typed JSON. The binary store preserves unknown fields and extensions.

Imported files in `assets/` keep their basename and extension after a 12-character SHA-256 prefix. The manifest retains the full digest. Resolve files by artifact ID with `spheredim locate PROJECT ID`. To name old imports, supply a JSON object mapping IDs to basenames, for example `{"raw":"scan.zip","program":"prepare.py"}`. Preview the changes with `spheredim assets-rename PROJECT --names=names.json` and add `--apply` to update the files and manifest. The migration uses hard links within the project and preserves artifact IDs.

## Amend a graph node

Use `amend-node` to edit a node in a new graph revision. Preview the change first. The report shows the source and target selectors and the node before and after the edit. In the demo project, try the following commands.

```sh
printf '%s\n' '{"title":"Compare edges","notes":"Lower error wins."}' > .local/compare.patch.json
.local/bin/spheredim amend-node .local/demo evaluation@1/compare --revision 2 --patch .local/compare.patch.json
.local/bin/spheredim amend-node .local/demo evaluation@1/compare --revision 2 --patch .local/compare.patch.json --apply
.local/bin/spheredim plan .local/demo evaluation@2/compare
```

Use a partial [Node](../proto/spheredim/project/v1/graph.proto) in ProtoJSON. Each supplied field replaces that entire field. Include the complete `dependencies` map to change an input or the complete `executor` to change command settings. Omit fields to keep them, or use `null` to clear an optional field. The node ID must stay the same.

Applying appends a revision without running jobs. Earlier revisions, checkpoints and attempts keep their original bindings. To reuse a prior result, pin its artifact ID in `dependencies` or point an upstream checkpoint node at the saved checkpoint. Use `plan` to check that the new revision can resolve its input files before running it.

## Classify checkpoints and artifacts

Open **Graph → History → Checkpoints** to filter by retention tag. The model **Source** menu searches both checkpoint and artifact tags. A checkpoint describes a result. An artifact identifies a particular file that several results may share. Tagging either leaves the other unchanged.

| Tag | Intended use |
| --- | --- |
| Mainline | Selected results and the inputs needed to keep using them |
| Intermediate | Reusable steps, validation reports and comparisons |
| Temp | Disposable trials or scratch outputs |
| Unclassified | No decision yet, including existing records without a tag |

Use exact IDs from `spheredim inspect PROJECT`. Preview a selection, then add `--apply` to save it. Repeat either selector to edit several records in one transaction. An unknown ID rejects the entire selection.

```sh
spheredim tag PROJECT mainline --checkpoint CHECKPOINT_ID --artifact MODEL_ID
spheredim tag PROJECT mainline --checkpoint CHECKPOINT_ID --artifact MODEL_ID --apply
spheredim tag PROJECT intermediate --checkpoint STUDY_ID --apply
spheredim tag PROJECT temp --artifact TRIAL_ID --apply
spheredim tag PROJECT clear --artifact TRIAL_ID --apply
```

The [project schema](../proto/spheredim/project/v1/project.proto) uses the same `RetentionTag` enum for both records. ProtoJSON uses `retentionTag` with `MAINLINE`, `INTERMEDIATE` or `TEMP`. An omitted field or `RETENTION_TAG_UNSPECIFIED` means unclassified. The CLI's `clear` operation returns a record to that state.

Tags describe intent. They neither trigger deletion nor block an explicit cleanup. Check the artifact's availability and impact separately. Expiring or collecting a file preserves its tag.

## Collect artifact files and keep their history

Open **Artifact → Eviction impact** in the viewer or run `spheredim impact PROJECT ID ...`. The report lists files, missing paths, checkpoints (including inherited ports), graph bindings, tabs, attempts and blockers. The viewer uses the read-only `GET /api/impact/{id}` endpoint under the project URL. SphereDim sees declared references. It cannot detect filenames embedded in scripts or links saved outside the project.

All cleanup commands preview by default. Review the report before adding `--apply`. Each report describes the state **before** the action. Check `applied` and run `impact` again to see the result.

1. Run `spheredim expire PROJECT ID ...` to preview. Add `--apply` to mark the selected artifacts **expired**. This immediately stops previews, downloads and new runs that need those files. The bytes stay on disk.
2. To undo expiration while the files are intact, run `spheredim retain PROJECT ID ... --apply`.
3. Run `spheredim gc PROJECT` to review all expired artifacts, or supply IDs to narrow the selection. Run `spheredim gc PROJECT ID ... --apply` to remove the selected files. The artifacts become **evicted**. Checkpoints, receipts, logs and downstream outputs stay intact. Each eviction records its time and former paths. Reimporting identical bytes with compatible types can restore a content-addressed asset.

Collection only removes regular files under `attempts/<id>/outputs/`. Imported snapshots in `assets/` require `--include-imports` at both expiration and collection. Running inputs, the preferred checkpoint, current workspace bindings and shared paths can block cleanup. Historical references and graph bindings appear in the report even when they allow cleanup. There is no automatic expiration or cascading deletion.

A blocker stops the batch before deletion. Applying a plan rechecks references and file identity. The reported `eligibleBytes` counts file sizes. Shared disk blocks can reduce actual space reclaimed. Filesystem deletion across multiple files is not atomic. After an interruption, preview again and check missing paths before retrying collection.

## Add a viewer

The workspace controls permanent tabs. Opening a port creates a local preview and leaves the workspace untouched. [registerPreview](../cmd/spheredim-viewer/src/panels/previewRegistry.ts) maps a content type or transport MIME type to a preview. A factory receives the port name and can return a registered panel. Unknown formats still show the artifact location and an explicit download link.

Enable the `web` plugin to embed a custom interface in the workspace. Use a [ViewerNode](../proto/spheredim/project/v1/graph.proto) when a view combines inputs. For example, mount the [metrics viewer](../cmd/spheredim-viewer/interfaces/metrics) with `--viewer metrics=cmd/spheredim-viewer/interfaces/metrics` and add this node to a graph where `initial` and `refined` each publish a `metrics` port. The two runs must use the same evaluation images in the same order for the chart to be meaningful.

```json
{
  "id": "compare",
  "title": "Compare image quality",
  "typedConfig": { "@type": "/spheredim.project.v1.ViewerNode" },
  "dependencies": {
    "baseline": { "upstream": { "nodeId": "initial", "port": "metrics" } },
    "candidate": { "upstream": { "nodeId": "refined", "port": "metrics" } }
  },
  "viewers": [{
    "name": "Compare scores",
    "typedConfig": { "@type": "/spheredim.viewer.v1.ViewerPanel", "module": "metrics" }
  }]
}
```

The module receives `input.baseline` and `input.candidate` as artifact IDs in its query string. Resolve each ID against the project’s `api/assets/` endpoint. The viewer waits until every input resolves. It has no executor and creates no attempt. For a built-in model view, bind the model and camera collection as dependencies and refer to their names in `ModelPanel.port` and `ModelPanel.cameraPort`.

For several clouds, set `ModelPanel.format` to `points-ply` and supply `layers` instead of a single port. Give each layer a unique `id`, a `PointCloud` representation and a `sources` map with `points` and optional `poses` port names. Bind those ports through viewer node dependencies, checkpoint outputs or a pinned workspace panel’s `inputs` map. Each layer’s `worldFromLayer` is a row-major 4×4 matrix. Rotation, translation and positive uniform scale place both the points and the camera centers in the common scene. Omit the matrix for identity. Source selects the active track. Layers controls visibility, color by scan and point size.

Use a [USD stage](techniques/03-usd-scenes.md) to compare a Blender USDZ, splats, point clouds and meshes in one view. Choose **Source** for a single result and **Layers** to overlay results or save the layout.

## Save a viewer as a checkpoint

The [composition example](../examples/composition) combines one camera path, a point cloud and two Gaussian splat layers from three different checkpoints. A `ViewerNode` declares the viewer and names its inputs. Each input can refer to an artifact ID or a saved output on another node. Use a `CheckpointNode` for each specific iteration you want to keep.

```sh
.local/bin/spheredim compose PROJECT review@1/compare --id review
```

This saves the viewer's graph revision and maps each input name to its resolved artifact ID. The checkpoint records its source checkpoints as parents. A parent contributes only the selected ports. SphereDim rejects ambiguous runs and expired or evicted artifacts. The operation reads project metadata, so it can run while a provider is offline. It creates no worker attempt and copies no media.

Open the new checkpoint from history to replay that selection. Opening the viewer node in the graph uses the graph's current inputs. A replay pins the project artifact IDs. Keep the underlying bytes available and use versioned resource paths for external data that must stay reproducible. Check eviction impact before deleting a source.

## Execution and serving

See the [UML component and sequence diagrams](diagrams/README.md) for service boundaries, checkpoint writes and on-demand reads.

Run trusted commands only. The native worker inherits its host's permissions. Each attempt has `inputs/`, `scratch/`, `outputs/` and `run.log`. Local results stay in `outputs/`. When moving a project, copy its directory and keep its [external outputs](#publish-an-external-output) reachable. The separate `spheredim-worker` accepts one resolved job over stdin. The local CLI runs the same worker code directly. Dispatch across machines and environment provisioning are still external.

For development, `go run build.go web` builds the browser interface in `cmd/spheredim-viewer/dist`. From the v2 root, run `go run ./cmd/spheredim-viewer PROJECT` to serve that directory. Run the full build again to embed interface changes in the standalone launcher. Only `spheredim-viewer` accepts `--web` and `--viewer`. Both options work with a local project or `--server URL`.

You can also [serve multiple projects](#connect-to-a-spheredim-server) directly with `spheredim-viewer path/to/project --also path/to/second`. Each project needs a distinct ID. The first project keeps the root URL. `/api/projects` lists the available projects and `/projects/<id>/` opens one directly. It supports byte ranges for large artifacts and log tails. The default listener is loopback. Anyone who can reach the listener can read the selected projects’ inputs, outputs, artifact locations and logs.

```sh
go run build.go bundle field
.local/bin/spheredim-viewer .local/demo --web .local/viewers/field.zip
```

To keep the main explorer and mount the [field interface](../cmd/spheredim-viewer/interfaces/field) alongside it, use `--viewer field=.local/viewers/field.zip` instead of `--web`. Open `/viewers/field/` or enable the `web` plugin and reference the module from a ViewerPanel.

### Report job progress

Activity shows the local start time and elapsed time for running jobs. Finished jobs show their start time and duration. Hover over the duration for the finish time. For older local runs, the viewer can recover the start time from the timestamp in the attempt ID. A command can also report how much work it has done. Write the latest [Progress](../proto/spheredim/compute/v1/runtime.proto) message as ProtoJSON to the path in `SPHEREDIM_PROGRESS_FILE`. For example, a Python program processing photographs can call this function after each batch.

```python
import json
import os
from pathlib import Path

def report_progress(done, total):
    name = os.getenv("SPHEREDIM_PROGRESS_FILE")
    if name:
        path = Path(name)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps({"done": done, "total": total, "unit": "photos"}))
        temp.replace(path)
```

Use nonnegative whole numbers. A positive `total` gives the viewer a percentage and a progress bar. Omit `total` to show just the count and optional unit. The example replaces the file atomically so a reader sees a complete update.

During `spheredim run`, the worker samples the file once per second and once more on exit. The attempt keeps the last valid value. Missing, malformed or oversized updates (over 4 KiB) leave the job and its logs alone. The exit status still determines whether the command succeeded. When running `spheredim-worker` directly, the caller can read `progress.json` from the attempt directory.

### Organize job logs

Activity starts with job logs collapsed. Select a job to read its log. The Graph link opens the node and graph revision that ran the job.

A worker can print Buildkite-style headings on separate lines. Each heading starts a section that ends at the next heading or the end of the log.

| Worker output | Initial display |
| --- | --- |
| `--- Estimate depth` | Open while this is the last section |
| `~~~ Camera diagnostics` | Closed |
| `+++ Validation results` | Open |
| `^^^ +++` | Expand the current section, for example when a check fails |

The viewer starts with the last 64 KiB. Choose **Load earlier** to retrieve headings outside that range. If the loaded text contains no headings, the viewer folds long logs into groups of 50 lines. The numbers refer to the loaded text and can change as you load earlier output.

## Expose resources from a pipeline

A pipeline can run an artifact server alongside SphereDim. It can serve a file in place, read part of an archive or compute a response on demand. The pipeline owns the format and the storage. Each artifact server registers one ID that every project on the same SphereDim server can use.

Run one `spheredim-artifact-server` per machine. Its [startup configuration](../examples/resources/README.md#choose-implementations-at-startup) selects executable implementations and their routes. The proxy opens a Unix domain socket for each child and registers once with the project API. The local programs never register. The file and USD implementations can work from the same manifest.

Follow the [artifact server example](../examples/resources/README.md) to serve a point cloud and camera poses. The [USD layout example](techniques/03-usd-scenes.md#read-a-layer-from-an-artifact-server) shows how to use a resource as a scene layer.

### Browse files in the viewer

Open **Artifacts** and choose **Browse** on a provider. The media plugin adds this button to each route that advertises `spheredim.files.v1.FileService`. **This project** shows files and directories referenced by available artifacts in the selected project. **All files** shows everything the route publishes. The filter changes what you see and does not restrict access.

**Project storage** lists files saved in the project itself. A file with both a local path and a provider URI appears in both places. The provider count shows how many available artifacts in this project reference the provider. It can be zero even when the provider serves many files for other projects.

Search by name or path, open a directory or inspect a ZIP or USDZ archive. The viewer requests the archive index first and waits for you to choose a member. You can preview a file, download it or copy its `resource:` URI for a graph. Text previews stop at 64 KiB. For PLY files the viewer shows the header when it fits in that range.

### Register the proxy with the project API

Match `--id` to the graph. For example, `resource:survey/points.ply` asks the artifact server registered with `--id survey` for `points.ply`. Keep that ID and path when moving the data so existing graphs and checkpoints still resolve. The older `--name` flag is an alias.

Both `spheredim serve PROJECT` and `spheredim-viewer PROJECT` accept registrations at `http://127.0.0.1:5189` by default. When using `spheredim-viewer --server URL`, give the artifact server that same project API URL.

**Use a trusted network.** SphereDim uses plain HTTP without authentication. Anyone who can reach the project API can read projects and replace an artifact server registration.

For example, start the project API on `192.168.1.10` and the artifact server on `192.168.1.20`. Substitute the actual addresses on your network.

```sh
# Project machine
.local/bin/spheredim serve .local/demo --addr 192.168.1.10:5189

# Machine with the data
.local/bin/spheredim-artifact-server examples/resources/server.json \
  --id survey --server http://192.168.1.10:5189 --listen 192.168.1.20 --port 5191
```

`--listen` selects one local IP for both the outgoing registration and incoming resource requests. The project API connects back to the source IP it observed and the port supplied by the artifact server. Omit `--port` to use an available port.

Open **Artifacts** in the viewer to see the artifact servers registered with the project API across all projects. Each entry shows the endpoint, renewal and expiration times, resource prefixes, read operations and RPC services. The artifact count covers the selected project. An artifact with locations on two servers counts once on each. The viewer refreshes the list every five seconds while the tab is open.

To distinguish storage locations on one machine, start a server for each location with its own configuration and ID. Use `--description "Survey archive"` to explain what a server provides. Anyone with viewer access can read this description. The registry omits command arguments and local configuration files.

For the same details in a client, use `ArtifactRegistry.List`. For IDs alone, request `GET /api/artifact-servers` from the project API.

If the ID is in use, startup fails. Add `--force` to replace the registration for every project using that ID. Renewals omit `--force`, so the old process exits when it encounters the replacement.

The proxy calls [ArtifactRegistry](../proto/spheredim/rpc/v1/registry.proto) at `/api/rpc` using Connect with binary protobuf. It calls `Register` at startup, renews every 10 seconds and calls `Unregister` on shutdown. The API keeps registrations in memory. A registration expires after 30 seconds without a renewal.

### Read resources and query artifacts

Use a Connect client for structured calls. For the example proxy named `survey`, set the client base URL to `/api/resources/survey/rpc`. Include any configured mount prefix before `rpc`. A generated client appends the service and method names. Each method takes a protobuf message named `<Method>In` and returns `<Method>Out`.

| Service | Methods |
| --- | --- |
| [FileService](../addons/artifact-files/proto/spheredim/files/v1/files.proto) | `GetCacheInfo`, `ListResources`, `DescribeChunks`, `ListDirectory`, `Inspect`, `ReadPositions` |
| [UsdService](../addons/artifact-usd/proto/artifact_usd/v1/usd.proto) | `ListChildren`, `GetStage`, `GetPrim` |

The proxy routes calls by service name. A new addon can supply its own schema and client without changing the SphereDim server. The [example requests](../examples/resources/README.md#inspect-one-artifact) use Connect with ProtoJSON so you can try them with curl.

With the `media` plugin, open a ZIP artifact to search its directory, filter by file type and preview a member. For archives served by `FileService`, the viewer calls `Inspect` and fetches individual members. You can share a link to the selected file or download it separately. For local archives the viewer reads the ZIP directory by byte range and lists up to 200 entries.

The file addon can read stored members directly. On a cache miss for a DEFLATE member, the addon checks the entire member’s size and CRC before returning a GET response, even for a partial read. The default limit for both compressed and expanded sizes is 96 MiB. Set `--max-member-size` to change it. Two requests can decompress data at once. USDZ requires stored members. A directory entry without an `href` is unavailable for individual reads.

Set the file cache size in the file implementation’s `argv`, for example `["artifact-files", "artifacts.json", "--cache-size=3GB"]`. Each process defaults to 128 MiB. Use a whole number of bytes or a suffix such as `GB` (1,000,000,000 bytes) or `GiB` (1,073,741,824 bytes). Set `--cache-size=0` to disable caching.

The cache shares one budget across ordinary files, files in directories, archive data and verified decompressed members. Reading part of a large file can warm the cache for nearby reads. The service evicts the least recently used data first. By default, each request checks the source file’s identity, size and modification time. Restarting the process clears the cache.

For rarely changed files on a network share, add `--metadata-ttl=60s` to the same argument list. The service keeps up to 64 explicitly registered files open for one minute from the first request. Cached reads can then skip both opening the file and fetching its metadata. During that minute, a replaced or deleted file can still be served from the open descriptor. Leave the setting at zero for files that need to reflect changes immediately. Directory entries always use the usual path checks.

With the `media` plugin, open **Artifacts** to see each file service’s memory use, capacity and cumulative reads from files and cache. `FileService.GetCacheInfo` reports the same values in bytes. File reads include read-ahead and may be served by the operating system. These counters cannot measure actual network traffic. The memory limit applies to retained data. Requests in progress and other process memory use additional space.

Use GET and HEAD for files, archive members and layers that need a URL. These paths are relative to `/api/resources/survey/`.

| Path | Result |
| --- | --- |
| `points.ply` | The point cloud or a byte range |
| `model.usdz/stage.usda` | A hierarchy with relative references to deferred payloads |
| `model.usdz/member?name=maps%2Fwood.png` | The embedded texture, with byte offsets relative to that member |

SphereDim forwards range and conditional headers, strips browser credentials and rejects redirects from artifact servers. For partial reads, return HTTP 206 with a matching `Content-Range`. Use a revision or content hash in the path when readers need stable bytes across requests.

### Stream bytes on Linux

Prefer kernel transfers when the artifact server can send bytes unchanged. Choose the system call for the source and destination.

- For a regular file, use [sendfile(2)](https://man7.org/linux/man-pages/man2/sendfile.2.html) with the offset and length of the requested range. The [file addon](../addons/artifact-files/internal/service/http.go) passes regular files to Go’s HTTP server so it can use this optimization on supported connections. Archive members use bounded readers.
- For a relay between plain sockets, use [splice(2)](https://man7.org/linux/man-pages/man2/splice.2.html) through a pipe. Limit reads to the remaining response body. Drain the pipe to the destination before reading more. Keep headers, framing and the next response out of the transfer.
- Handle short transfers and interruptions. If the filesystem or socket cannot support the operation, resume with a bounded buffer at the first unsent byte. If the file ends early, close the connection. Appending an error page would corrupt the response.
- Keep the normal stream writer for userspace TLS, compression and generated responses. Bypassing that writer can send plaintext or invalid data.

These optimizations apply to each connection separately. The artifact proxy, project API and standalone viewer use Go HTTP reverse proxies with reusable 32 KiB buffers. Each still copies response bodies. A worker with a local mount can skip the HTTP path entirely.

### Publish an external output

Declare where readers will find each result in the graph. Start the artifact server before running the node. The program decides how to write the result, whether that means renaming a file on a mount or using a storage service's own client.

The [runnable storage example](../examples/storage) uses these node outputs.

```json
{
  "outputs": {
    "splat": {
      "location": "resource:survey/results/{attempt}/tinted.splat",
      "mediaType": "application/octet-stream",
      "contentType": "model/vnd.spheredim.splat",
      "retentionTag": "MAINLINE"
    },
    "metrics": { "mediaType": "application/json", "retentionTag": "INTERMEDIATE" }
  }
}
```

Only the local file belongs in the executor's `Command.outputs` map, here `{"metrics":"metrics.json"}`. An output port with a `location` must have a unique `resource:provider/path`. Retention tags are optional and independent of location.

1. Inspect the output templates with `spheredim plan PROJECT NODE`. Planning makes no network calls.
2. Run `spheredim run PROJECT NODE --server URL` with the project API base URL. SphereDim checks that each output provider is registered. Use `{attempt}` to give each run its own path. For a fixed path, the engine checks for HTTP 404 before launching to avoid reusing an existing file.
3. The worker sets `SPHEREDIM_ATTEMPT_ID` and `SPHEREDIM_OUTPUT_LOCATIONS` for programs with external outputs. The latter is a JSON object mapping external port names to expanded URIs. The [example program](../examples/storage/process.py) writes a temporary file and renames it into place before exiting. Programs must keep published bytes immutable.
4. The CLI checks local files and sends an HTTP HEAD request for each external output. HTTP 200 confirms the path is readable. The engine records the size when supplied. The program remains responsible for validating the contents. If any check fails, the attempt receipt retains the declared locations and the project publishes no checkpoint.

Use `spheredim locate PROJECT ID` or the viewer's **Copy artifact location** to get a path or resource URI. An offline provider leaves the location visible. The project’s garbage collector never removes provider files. The pipeline owns cleanup, including files left by failed attempts.

The [publication sequence](diagrams/README.md#publish-an-external-output) shows the local CLI workflow. Running the standalone worker with a planned job uses its attempt directory name as the ID. The worker passes the same environment to the program. It does not register providers or publish a project checkpoint.

### Bind worker inputs

A project can identify a capture with `{"id":"capture","locations":["resource:survey/raw/scan.zip"]}`. Initialization records the location without copying the ZIP. When the provider is registered, the viewer can read it through the project's usual `/api/assets/capture` URL.

If the project already has a copy, keep its local path and add the resource URI for the same bytes. For example, `"locations":["assets/scan.zip","resource:survey/raw/scan.zip"]` lets workers use the local file and lets other machines find it by server ID. `GetLocation` reports the first resource URI. The CLI and the project's asset endpoint try local files first and fall back to that URI when no local copy is available. Garbage collection only removes files the project manages locally.

Pass `--server URL` to `plan` and `run` to resolve resource inputs through the project API. The worker downloads these inputs to the attempt directory. To use a local mount or a different endpoint, pass a trusted JSON file with `--resources bindings.json`. Bindings keyed by exact artifact ID take precedence over automatic resolution.

```json
{
  "capture": {
    "path": "/mnt/captures/scan.zip",
    "url": "http://127.0.0.1:5189/api/resources/survey/raw/scan.zip",
    "direct": true
  }
}
```

Use the SphereDim address reachable from the worker. The loopback example assumes both processes run on one machine. Either location can be omitted. When both are present, the worker first tries to open the local path. If it cannot open the file, it uses the URL. Supply the same revision at both locations. A receipt records the artifact ID and does not compare the two copies.

- For a program that needs a local file, omit `direct`. The worker copies the file or downloads it to the declared input filename under `inputs/`. A failed transfer fails the attempt.
- For a program that understands a directory or a URL, set `direct` and pass an entire argument such as `{resource:scan.zip}`. Use the executor's input filename here. The worker substitutes the absolute local path or the URL without fetching any bytes. The program chooses which queries or ranges to read. Use a read-only mount if the program must never change the original.
- For a resolved job sent to `spheredim-worker`, key `resources` by input filename. Each filename belongs in exactly one of `inputs` and `resources`. A staged placeholder resolves to `inputs/scan.zip`.

### Register a viewer for an artifact type

Use a versioned reverse DNS namespace and a case-sensitive type name, such as `io.github.nonlogicaldev.spheredim.v1/UsdStage`. Keep the MIME type in `mediaType` for graph outputs and in the HTTP `Content-Type` header for responses. In the graph schema, put the namespaced type in `contentType`. The example provider uses `artifactType` in its manifest and sends `X-SphereDim-Artifact-Type`.

```ts
import { registerArtifactViewer } from "../cmd/spheredim-viewer/src";

const unregister = registerArtifactViewer("org.example.survey.v1/FieldNotes", () => ({
  kind: "text",
}));
```

A plugin can call `previewFor(await inspectResource("survey/notes.txt"), "notes")` to select a viewer with a HEAD request. Exact type registrations take precedence over MIME and extension matching. Duplicate registrations fail. Call the returned function when unloading a plugin.
