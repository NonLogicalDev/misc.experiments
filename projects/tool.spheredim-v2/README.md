# SphereDim v2

SphereDim records how a 3D result was made and lets you inspect it from the same project. A graph connects operations through named inputs and outputs. An attempt records one execution. A successful attempt publishes a checkpoint with links to its parents and files.

## Try a project

Use Go 1.24 or later with a C compiler for SQLite, uv, jq, Bun, Rust and the `wasm32-unknown-unknown` target. Run these commands from this directory.

```sh
rustup target add wasm32-unknown-unknown
go run build.go test
.local/bin/spheredim init examples/walk .local/demo
.local/bin/spheredim plan .local/demo compare
.local/bin/spheredim run .local/demo compare
.local/bin/spheredim serve .local/demo
```

Open [the explorer](http://127.0.0.1:5189/). The small example uses a synthetic point cloud, camera track and sample scores. Select a node to inspect its inputs, attempts and logs. The comparison node uses jq and publishes a new checkpoint. [The photo example](examples/photos) uses independent cameras.

`go run build.go build --headless` builds the CLI and worker without the browser toolchain. `go run build.go desktop` adds the GPUI point viewer. Open the example with `.local/bin/spheredim view .local/demo`. The Rust renderer uses Metal on macOS, Vulkan on Linux and WebGPU on the web. The browser also has a WebGL fallback for points. Its mesh and Gaussian panels currently use Three.js and Spark with WebGL2.

## Build a reconstruction

The [iOS scan](adapters/ios) and [X5 walk](adapters/walk) recipes use the same worker. Start with the iOS recipe if you have raw color images, depth maps and calibrated poses in a 3D Scanner App backup. The X5 experiment requires a previous rig solve. Each directory contains a portable project definition. See [the adapter guide](adapters) for staging, training and preview conversion.

## Extend the project

- [Project](proto/spheredim/project/v1) defines resources, checkpoints, artifacts and graphs. Each node can have its own typed settings, executor and viewers. Use dependencies for data flow and links for relationships such as comparisons.
- [Compute](proto/spheredim/compute/v1) describes commands, environments and attempts. The CLI runs one explicitly selected node at a time. Use `graph@revision/node` to disambiguate a name. A downstream node can consume an earlier result by port. After multiple successful runs, pin an artifact in the graph to choose between them.
- [Viewer](proto/spheredim/viewer/v1) defines layouts, optional panels and scene layers. The default workspace offers Graph and Activity. Nodes can add several views or none. Pin a panel to a checkpoint or let it follow the selection. Link the `modelCamera` channel on two model panels that use the same camera asset to keep a shared track position and heading.
- [Browser components](viewer/src/index.ts) expose the project client, renderer, panel registry and message channels. Register an implementation by its versioned protobuf type. A custom interface can also replace the whole workspace.
- `spheredim add-asset PROJECT FILE --media-type application/json` imports an independent file and prints its content ID. `spheredim add-workspace PROJECT layout.proto.json` appends a workspace revision. The last published workspace opens by default.

The project directory stores a SQLite manifest and attempt receipts as binary protobuf. Portable definitions use `*.proto.json`. A leading slash in an Any type URL is sufficient here. The suffix after the last slash identifies the message. Register the descriptor before importing new typed JSON. The binary store preserves unknown fields and extensions.

## Execution and serving

Run trusted commands only. The native worker inherits its host's permissions. Each attempt has `inputs/`, `scratch/`, `outputs/` and `run.log`. Published files stay in `outputs/`. Copy the complete project when moving it. The separate `spheredim-worker` accepts one resolved job over stdin. The local CLI runs the same worker code directly. Dispatch across machines and environment provisioning are still external.

The server reads one project. It supports byte ranges for large artifacts and log tails. The default listener is loopback. Anyone who can reach the listener can read the project's declared inputs, outputs and logs.

```sh
go run build.go bundle field
.local/bin/spheredim serve .local/demo --web .local/viewers/field.zip
```

To keep the main explorer and mount the [field interface](viewer/interfaces/field) alongside it, use `--viewer field=.local/viewers/field.zip` instead of `--web`. Open `/viewers/field/` or reference the module from a ViewerPanel.
