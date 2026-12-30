# SphereDim v2

SphereDim is a photogrammetry workbench for flexible, agent-aided or agent-driven reconstruction pipelines.

The workbench enables you to collaborate effectively with AI agents over hundreds of iterations, giving them the freedom to build out whatever pipeline your project needs. This combination of flexibility and structured iteration opens the door to extremely tricky 3D reconstructions that would be infeasible to create or clean up by hand.

![The Gaussian splat viewer shows a stand of trees. The Radar panel lists nearby camera poses from the walk.](docs/images/insta360-walk.png)

*An [Insta360 X5 walk](docs/techniques/10-insta360-x5.md) reconstructed with 3D Gaussian Splatting. Move through the scene and use Radar to find the recorded views closest to yours.*

## How it works

You can think of SphereDim as a harness for agent-driven photogrammetry pipelines. You’re not limited to a set of canned pipelines. The project graph gives your agent a canvas to fill in based on the current state of the art and what works for your data.

Plug in an existing open source project, bring your own pipeline or mix and match parts of both. Let the agent take over the boring work of connecting everything together and working through the tedious cleanup.

Photogrammetry uses overlapping photographs to reconstruct a scene in 3D. A typical pipeline matches features across photographs, estimates the camera position and orientation for each shot and works out where those features are in 3D. You might already have a tool you like for matching features and want to try three different ways of estimating camera positions.

SphereDim records each operation and each iteration in the graph. In this example, all three approaches can reuse the same feature matches. You can follow the experiments in the browser and compare the camera positions they produce.

- Each operation can run a program written in any language. You or your agent specify the command, the files it needs and the outputs to keep.
- Those files are **artifacts**. They can be anything from a set of camera positions to a 3D model or a report. You can use the built-in viewers or have the agent [create a viewer tailored to an artifact](docs/reference.md#add-a-viewer).
- Each successful run creates a **checkpoint** linking its outputs to its inputs. You can [mark the versions worth keeping](docs/reference.md#classify-checkpoints-and-artifacts) and test new approaches against them.

You bring your own AI agent. It uses the same project files and command-line tools you do. You can give it a link to the exact view you’re looking at, ask it to work on one step or let it drive the whole reconstruction.

![SphereDim’s graph connects two reconstructions of the walk to a step that compares them from matching camera positions.](docs/images/insta360-graph.png)

*Did adjusting the camera poses help? This graph compares the two reconstructions of the walk from the same viewpoints, including positions off the recorded path.*

## Try it without a scan or an agent

The [synthetic example](examples/walk) contains a **point cloud**, a set of colored points in 3D. The points form a knot, and a virtual camera follows a path around it. You'll open the scene, then add a measurement to the project.

### Build the command-line tools and browser viewer

Install [Go](https://go.dev/dl/) 1.24 or later, [uv](https://docs.astral.sh/uv/), [Bun](https://bun.sh/), [Node.js](https://nodejs.org/) and [jq](https://jqlang.org/). The example uses jq to read the camera positions. The first build downloads dependencies.

Run the build from `projects/tool.spheredim-v2` in a checkout of this repository. The default viewer includes Graph, Activity and logs. For this example, enable the point cloud viewer and media previews.

```sh
go run build.go build --plugins=points,media
```

You can [choose other plugins](docs/reference.md#build-options) as your project grows. If your projects are already on a SphereDim server, [connect the viewer to the server](docs/reference.md#connect-to-a-spheredim-server) and choose a project from the header.

### Open the scene

Use a new directory for the demo. The Go launcher includes the browser interface. It serves the project locally until you stop it with Ctrl+C.

```sh
.local/bin/spheredim init examples/walk .local/demo
.local/bin/spheredim-viewer .local/demo
```

Open [SphereDim](http://127.0.0.1:5189/) in your browser. In **Graph**, select **Points** under **Input scene**. Drag to orbit the knot. Choose **Follow track** and step through the camera positions.

### Add a measurement

Does the camera end up where it started? An agent can answer this by adding a computation to the project. The [camera track example](examples/track.proto.json) shows the project definition it could write.

Stop the server, then run the following commands. Only run project definitions you trust. Their commands run with your local permissions.

```sh
.local/bin/spheredim add-graph .local/demo examples/track.proto.json
.local/bin/spheredim plan .local/demo measure
.local/bin/spheredim run .local/demo measure
.local/bin/spheredim-viewer .local/demo
```

Refresh the browser. In **Graph**, open **Track report** under **Measure camera track**. The camera traveled about 23.44 scene units over 81 samples. The distance between its first and last positions is zero, so the track forms a closed loop.

The **graph** shows how the steps connect. In this example, a line connects the camera positions from **Input scene** to **Measure camera track**. The `plan` command showed which file would supply those positions. The `run` command ran the measurement and saved a checkpoint linking the report to its inputs. You can find it in **History**.

## Reconstruct your own scan

The [reconstruction recipes](addons/adapters) are starting points for two types of recordings. Each lists the additional software and data it needs.

- The [3D Scanner App recipe for iOS](addons/adapters/ios-3d-scanner) takes a 3D Scanner App backup ZIP with original photos, depth maps and camera poses. A depth map records distances from the camera. A camera pose records its position and orientation. You can combine the depth maps into a triangle mesh, a surface made of connected triangles. You can also use 3D Gaussian Splatting to render new views from the photos.
- The [Insta360 X5 recipe](addons/adapters/insta-360) takes a dual-stream recording and an existing calibration and camera trajectory for that recording. It assumes you have already estimated how the camera moved.

If you have only a folder of photos, neither recipe can reconstruct it directly. You can [define a project](docs/reference.md#extend-the-project) that runs your own photogrammetry tools.

## Further reading

- [Viewer controls](docs/reference.md#explore-a-reconstruction) cover camera tracks, photo comparisons and recording a path through the scene.
- [Reconstruction techniques](docs/techniques/README.md) explain how to investigate missing surfaces, moving objects and floating Gaussians.
- [Compose a scene](examples/composition) shows how to combine a camera track, a point cloud and two Gaussian splat layers from different checkpoints without copying the source files.
- [Artifact server example](examples/resources/README.md) shows how to use `spheredim-artifact-server` to share files and directories across projects or query part of a USD scene.
- [Project reference](docs/reference.md) covers build options, custom processing steps, viewers and storage management.
