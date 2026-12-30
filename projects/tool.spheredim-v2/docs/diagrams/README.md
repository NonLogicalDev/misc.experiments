# SphereDim services and data flows

The CLI writes the project. The viewer reads it through the project API. The browser assembles a scene from the artifacts that a checkpoint identifies.

## Service boundaries

![UML component diagram of the browser, viewer launcher, project API, CLI, artifact server, addons and storage](services.svg)

[Component diagram source](services.puml)

- **Viewer** — With `--server URL`, [spheredim-viewer](../../cmd/spheredim-viewer/remote.go) serves the UI and forwards reads to `spheredim serve`. With a local project directory, [the launcher](../../cmd/spheredim-viewer/main.go) hosts the same API in process.
- **Project API** — [ProjectService](../../proto/spheredim/rpc/v1/project.proto) exposes the project catalog, graph, checkpoints and attempts. [HTTP routes](../../internal/server/server.go) serve files and logs. Each project has its own SQLite manifest and files.
- **Artifact server** — Each [spheredim-artifact-server](../../cmd/spheredim-artifact-server) registers an ID with the project API. A graph can refer to files on several machines by ID. The [network example](../reference.md#register-the-proxy-with-the-project-api) shows how the API reaches each server on a trusted network.

## Run a node or compose a checkpoint

![UML sequence diagram comparing local command execution and metadata-only composition](checkpoint.svg)

[Execution and composition diagram source](checkpoint.puml)

The [local engine](../../internal/engine/run.go) calls the worker in process. An external scheduler can instead pass one resolved job to [spheredim-worker](../../cmd/spheredim-worker/main.go) as JSON on stdin. The project API does not dispatch jobs. A [worker input](../../internal/worker/resources.go) can use a local path or an HTTP URL.

In the [composition example](../../examples/composition), the [compose command](../../internal/engine/compose.go) saves the graph revision, viewer node, parent checkpoint IDs and five port bindings. Replaying the checkpoint requires the original files to remain available.

## Publish an external output

![The program writes directly to provider storage. The CLI checks registration and reads headers before publishing a checkpoint.](publication.svg)

[Publication sequence source](publication.puml)

In the [storage example](../../examples/storage), the program writes a splat to a directory that the file addon already serves. It writes a small JSON report to the project. The engine checks both outputs and publishes them together. The [worker](../../internal/worker/worker.go) runs inside the CLI in this sequence.

## Open a checkpoint and show a layer

![UML sequence diagram showing GetProject, the USDA layout, initial camera and splat reads, and a later point cloud request](replay.svg)

[Viewer sequence source](replay.puml)

The [browser client](../../cmd/spheredim-viewer/src/client/api.ts) calls `ProjectService.GetProject` with Connect and ProtoJSON. The diagram uses the default project URL. For a named project, prefix project API paths with `/projects/{id}`.

The [USD layout](../../examples/composition/scene.usda) names the layers. The checkpoint binds each input port to an artifact ID. Turning on the checkpoint point cloud reads `/api/assets/points`. Turning on the separate survey layer reads `/api/resources/survey/points.ply` through the provider below.

## Browse and stream a provider resource

![UML sequence diagram of addon startup, provider registration, a ListChildren RPC to artifact-usd and a byte range request to artifact-files](resources.svg)

[Provider sequence source](resources.puml)

The [example configuration](../../examples/resources/server-usd.json) starts two executables. Each inherits a listening Unix domain socket. The [proxy](../../cmd/spheredim-artifact-server/host.go) waits for both readiness checks before it registers. The [registry](../../proto/spheredim/rpc/v1/registry.proto) pairs the connection’s source IP with the port the proxy reports.

This sequence assumes the provider manifest includes `model.usdz`. The [sample manifest](../../examples/resources/artifacts.json) ships with a point cloud and poses.

| Browser request | Handler | Result |
| --- | --- | --- |
| `POST /api/resources/survey/rpc/spheredim.usd.v1.UsdService/ListChildren` | [UsdService](../../addons/artifact-usd/proto/artifact_usd/v1/usd.proto) | Immediate children of the requested prim |
| `GET /api/resources/survey/model.usdz` with `Range` | [File addon](../../addons/artifact-files/internal/service/http.go) | Selected archive bytes with HTTP 206 |
| `GET /api/resources/survey/model.usdz/stage.usda` | [USD addon](../../addons/artifact-usd) | Stage description with deferred payload references |

The [object browser](../../cmd/spheredim-viewer/plugins/usd/Hierarchy.tsx) uses the renderer’s index or a cached branch when available. A request for immediate children and a range read are independent operations. The renderer can also fetch the whole archive.

## Regenerate the diagrams

Run `plantuml -failfast2 -nometadata -tsvg *.puml` in this directory with Graphviz installed.
