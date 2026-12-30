# Compare reconstructions on one USD stage

A stage describes where each result sits and which camera table belongs to it. A layer can name its artifact server and path directly. A layout that leaves those addresses open can use the project's port bindings to compare different runs.

See the [service diagram](../diagrams/README.md#service-boundaries) for the project API, artifact server and viewer.

Build the viewer with `go run build.go build --plugins=usd`. The USD plugin can open a USDA file with meshes and point clouds directly. To compare those objects with Gaussian splats or use a recorded camera track, bind the other artifacts to named ports in a USDA layout. The layout keeps the original assets separate.

Choose **Source** to see one result. Open **Layers** to show others at the same viewpoint. **Save layout** saves the transforms, visibility and point sizes. **Export model** opens or downloads the selected model package. Other layers keep their own source files.

## Compose results from different iterations

Use the [composition example](../../examples/composition) to save a viewer with a camera track from one checkpoint, a point cloud from another and two splats from a third. The small layout names the layers and their input ports. The [checkpoint](../reference.md#save-a-viewer-as-a-checkpoint) binds those ports to specific artifacts. A layer can also name a resource served by a pipeline.

The [viewer sequence diagram](../diagrams/README.md#open-a-checkpoint-and-show-a-layer) traces the requests from opening a checkpoint to enabling a hidden layer.

For example, open the scene with one splat visible. The viewer can show it along the camera track while the point cloud and second splat stay in storage. Turn on the point cloud to fetch it and compare the two reconstructions from the same viewpoint.

The viewer follows these links. A worker can publish the layout without mounting the other workers’ files. Keep separate transforms when runs use different coordinate systems. Sharing a camera track assumes compatible coordinates. Verify known features from multiple camera positions before comparing results.

## What viewers read

The runtime model is a tree of named objects called prims. `SceneStage` stores their paths, types, local transforms, visibility, properties and relationships. The stage is independent of files and rendering. A caller can build it from in-memory prims, use `composeScene` with an asset provider, or pass a checkpoint through `checkpointScene`. A USDA layout is one input to this process.

This example shows a house reconstructed from three scans. Each direct result under `/World` has its own transform. The house and splat share a camera set because the pose asset and transform match. A scan with a different alignment keeps its own camera set under its transform.

```text
/World
  house                            Xform → cameras /World/_Cameras_house
    Geometry                       Payload
      Model/…                      Xforms, Mesh → materials
      Looks/…                      Material
  splat                            Xform → cameras /World/_Cameras_house
    Splats                         GaussianSplat (paged RAD)
  garden                           Xform
    Geometry/Points                Points
    Cameras/Set                    CameraSet
      Pose_0                       Camera
      Track_0                      Track → ordered poses
  living                           Xform with points and cameras
  rooms                            Xform with points and cameras
  mesh                             Xform
    Geometry/Mesh                  Mesh
    Cameras/Set                    CameraSet
  _Cameras_house/Set               CameraSet
    Pose_0                         Camera
    …
    Track_0                        Track → ordered poses
```

Use relationships to discover the paths. Names assigned to imported objects and shared cameras may change across exports. A track has its own ID, title and ordered references to samples. Several tracks can use the same pose, or revisit it. Each sample can retain the source photo, timestamp, camera intrinsics and rig information. The camera table returned by `sceneCameras` is in world space.

```ts
import { projectSource } from "./cmd/spheredim-viewer/src";
import { bindStage, composeScene, sceneCameras, worldMatrix, register as registerScene } from "./cmd/spheredim-viewer/plugins/scene";
import { readStage, register as registerUsd } from "./cmd/spheredim-viewer/plugins/usd";

// Standalone entry point. The workspace registers selected plugins automatically.
registerScene();
registerUsd();

const scene = composeScene(bindStage(readStage(layout), panel.inputs), projectSource);
const garden = scene.get("/World/garden")!;
const cameras = await sceneCameras(scene, garden);
const [geometry] = scene.related(garden, "geometry");
await scene.load(geometry);
const [cloud] = scene.query("Points", garden);
const xyz = cloud.data.geometry.attributes.position.values;
const worldFromCloud = worldMatrix(cloud);
```

Queries inspect the currently loaded tree. `load` populates one payload and shares concurrent reads. Looking up a camera set leaves the geometry unloaded. Mesh and point primitives expose typed attribute buffers. Meshes can also have indices, groups and material relationships. The USD importer preserves the hierarchy decoded by Three.js, including material bindings. The splat primitive exposes an encoding, a reader and an optional streaming URL. Spark handles paging, sorting and drawing. Individual Gaussians and points stay in batches.

For another backend, supply `read(artifactId, signal)` returning bytes, with optional `url(artifactId)` for streaming and `cameras(artifactId, signal)` for camera caching. For a new geometry encoding, pass a copy of `geometryReaders` with an importer returning prim descriptions. The runtime can query those prims without changes to the USDA layout vocabulary. The layout format still validates its own supported encodings.

## Read a layer from an artifact server

A [registered artifact server](../reference.md#expose-resources-from-a-pipeline) can supply the data for a named port. For example, the [sample process](../../examples/resources/README.md) serves a PLY point cloud and camera positions through one registration. A pipeline can publish this layout as its only viewer input.

```ts
const layout = writeStage([
  { id: "survey", title: "Survey", format: "points-ply", port: "points",
    resource: "resource:survey/points.ply", cameraPort: "track", visible: true, matrix: identity },
  { id: "track", title: "Cameras", format: "poses", port: "track",
    resource: "resource:survey/poses.json", visible: false, matrix: identity },
]);
```

The writer stores the full URI in each layer, for example `custom string spheredim:resource = "resource:survey/points.ply"`. The point cloud refers to the camera layer by its `track` port. Both layers open with `bindStage(readStage(layout), {})`. You can open the same file in another project that has access to the named server. The server must still have the files at those paths.

- An explicit resource takes precedence over a project binding for the same port. To pin a particular version, use a path that identifies that version.
- A layer without a resource can still use an input from a viewer or checkpoint. Leave the resource out when the same layout should accept different inputs on each run.
- **Layers → Save layout** writes the provider addresses of registered files and includes a camera layer for a separate camera port. A project file without a provider address still needs a project binding.

## Inspect a scene

Open a raw model artifact to inspect that file alone. A PLY preview reads the selected PLY even when a paged RAD is available. To see the model with its camera track, open a configured viewer such as **Splats** or **Scene**.

A USD file can explicitly reference other resources. Opening the file follows those URIs. If a layout leaves ports unbound, open it through a viewer that supplies those inputs.

Choose **Scene → Inspect tree** on a graph node, or select the USD file in **Artifacts → Browse**. The tree shows each layer’s data type and source file. Select a prim to see its path, transform and storage location. When the project has a record of the job that produced the file, the checkpoint link opens that step in the graph. A later checkpoint can carry the same file forward.

SphereDim saves provenance in `custom string spheredim:metadata:<key>` attributes on each layer. Select **USD attributes** to see the values. The metadata can include the artifact ID, locations, producing job and input artifact IDs. These attributes describe the data. Only the resource address or the port binding determines where the viewer loads it. Review paths and identifiers before sharing a layout outside the project.

## Open a served stage

The supplied iOS and Insta360 pipelines publish `scene.usda` as the first preview. The iOS fusion stage describes a mesh, depth points and camera poses. The paging stages reference the existing RAD data. Each layer declares its graph port and a relative USD asset path such as `custom asset spheredim:source = @preview.rad@`.

Open a USDA panel and add one of these parameters to its URL.

- `&stage=survey/run/scene.usda` reads the layout and resolves its relative sources in the same directory. Publish the referenced files there, including the inherited `poses.json` for the iOS paging stage. An explicit `spheredim:resource` can point to another registered server. This mode ignores unrelated checkpoint bindings.
- `&stage=survey/model.usdz/stage.usda` opens the model. Choose **Layers → Browse objects** to search the hierarchy. Select an object to see its details. The [OpenUSD addon](../../examples/resources/README.md#query-a-usd-stage) can return one object or just its points.

Remove the parameter to restore the checkpoint. The checkpoint supplies any ports without explicit resources. Relative sources let the same layout travel with its data without embedding PLY, RAD or JSON bytes.

## What the browser downloads

For an indexed USDZ, the object browser reuses the path table that the renderer already read. For a linked package without a loaded index, opening the object browser requests only the children of the current path from `UsdService.ListChildren`. Expanding an object requests its children. **Load all objects** explicitly requests a full hierarchy. The service can still read metadata locally to compose each response.

The viewer requests the active track and camera sets for visible layers. It defers geometry for hidden layers. A camera frustum test uses world-space bounds to select meshes. A wall can hide a mesh inside the frustum, so a selection can include objects behind that wall. A wide overview can load the whole scene.

For a static USDZ with one binary USD layer, the USD plugin first reads the archive directory, the crate index, transforms and mesh extents. As the camera moves it requests the selected meshes' attributes, material subsets and embedded textures by HTTP byte range. Loaded meshes stay available while the stage is open. A program traversing the stage can call `stage.canLoad(prim)` and `await stage.load(prim)` to populate deferred children explicitly.

The plugin reserves a buffer the size of the binary layer in memory. The optimization reduces network transfer. It does not split a single large mesh. It uses the full loader for servers without range support, packages with multiple layers, binary layers larger than 256 MiB and meshes without usable extents. Ordinary PLY files still load as a whole when shown. RAD uses Spark's own paging.

## Author a stage

1. Export the model with embedded textures and a USD Preview Surface material. Bake procedural base colors to UV maps. Check the exported model's world bounds, axis and units against the evaluated Blender geometry. A matching bounding box alone cannot detect bad normals or missing textures.
2. Use `writeStage` from `cmd/spheredim-viewer/plugins/usd/usdStage.ts` to write a UTF-8 USDA asset with content type `model/vnd.usda`. Each primitive has a stable ID, a display title and a data port. For example, these two layers share a camera table.

```ts
import { identity, writeStage } from "./cmd/spheredim-viewer/plugins/usd/usdStage";

const layout = writeStage([
  { id: "house", title: "Blender", format: "usdz", port: "model",
    cameraPort: "cameras", visible: true, matrix: identity },
  { id: "scan", title: "Reconstruction", format: "rad", port: "preview",
    cameraPort: "cameras", visible: false, matrix: identity },
]);
```

3. Configure a `/spheredim.viewer.v1.ModelPanel` with `format: "usda"` and `port: "stage"`. Bind `stage`, `model`, `preview` and `cameras` as viewer node dependencies, checkpoint outputs or pinned panel inputs. Use `model/vnd.usdz+zip` for the model. A single USDZ can also use a panel with `format: "usdz"` and `port: "model"`.
4. Check a wall corner, doorframe and roofline from several viewpoints. A constant offset suggests a transform error. If the error changes across the building, inspect the scan and pose estimates before adjusting the entire layer.

## Coordinates and interoperability

The stage is a static Z-up `/World` in metres. Each direct child is a USD Xform with a visibility token, one transform and custom `spheredim:*` attributes. The TypeScript matrix is row-major and acts on column vectors. Translation occupies indices 3, 7 and 11. The writer transposes it for USD. The reader reverses that step. Rotation, translation and positive uniform scale affect geometry and camera centres together. Camera directions remain unit length.

Supported data formats are `usdz`, `mesh-ply`, `points-ply`, `gaussian-ply`, `splat`, `spz`, `rad` and `poses`. The layer's optional `cameraPort` refers to a pose or track artifact in the same coordinate frame. Bind a world-space track only to geometry already in that frame.

Standard USD tools can inspect the Xforms and metadata in the layout. SphereDim resolves the port names and renders the scan formats. Opening the layout alone in another app shows the transform hierarchy without those assets. Use the self-contained USDZ for the textured model. The layout reader rejects unsupported composition, animation and nested transforms. The packaged model can have its own internal hierarchy.

## Verification

Run `bun test tests/usd-stage.test.ts` from `cmd/spheredim-viewer/`. The round-trip test uses `usdcat` when available. Alternatively, set `OPENUSD_PYTHON` to a Python executable with OpenUSD bindings. For a package, run `usdchecker --arkit model.usdz` and inspect it in the actual target viewer. In particular, verify flat-shaded surfaces, texture boundaries and overlaid camera positions.
