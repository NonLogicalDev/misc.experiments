# SphereDim v2

SphereDim is a photogrammetry workbench for flexible, agent-aided or agent-driven reconstruction pipelines.

The workbench enables you to collaborate effectively with AI agents over hundreds of iterations, giving them the freedom to build out whatever pipeline your project needs. This combination of flexibility and structured iteration opens the door to extremely tricky 3D reconstructions that would be infeasible to create or clean up by hand.

## How it works

Photogrammetry uses overlapping photographs to reconstruct a scene in 3D. A typical pipeline matches features across images, estimates the position and orientation of each camera and uses those estimates to work out where the features are in 3D.

In SphereDim you can decide how much of that pipeline you want to put together yourself. You can ask an agent to help with a single step or have it choose the tools, write the code, run experiments and evaluate the reconstruction.

You bring your own AI agent. It uses the same project files and command-line tools you do.

- **Build the pipeline.** Each step can run a program written in any language. You specify what files it needs, what command to run and which outputs to keep. Connecting the outputs of one step to the inputs of another gives you a graph you can explore in the browser.
- **Inspect the reconstruction.** You can follow the work as it runs, compare a 3D view with the original photograph and send the agent a link to exactly what you’re looking at. The agent can also [build a custom viewer](docs/reference.md#add-a-viewer) when you need to see something the built-in viewers don’t show.
- **Iterate.** Each successful run creates a **checkpoint** linking its outputs to its inputs. You can try several approaches using the same inputs, compare them and [mark the versions worth keeping](docs/reference.md#classify-checkpoints-and-artifacts). As you find problems, the agent can add checks to the pipeline and rerun them on later versions.

## Try it without a scan or an agent

The [walk example](examples/walk) contains a **point cloud**, a set of colored points in 3D. The points form a knot, and a virtual camera follows a path around it. You'll open the scene, then add a measurement to the project.

### Build the command-line tools and browser viewer

Install [Go](https://go.dev/dl/) 1.24 or later, [uv](https://docs.astral.sh/uv/), [Bun](https://bun.sh/) and [jq](https://jqlang.org/). The example uses jq to read the camera positions. The first build downloads dependencies.

Run these commands from `projects/tool.spheredim-v2` in a checkout of this repository. The first command builds the command-line tools. The second builds the viewer with WebGL support.

```sh
go run build.go build --headless
(cd viewer && bun install --frozen-lockfile && bun --bun vite build --base ./)
```

### Open the scene

Use a new directory for the demo. The server runs until you stop it with Ctrl+C.

```sh
.local/bin/spheredim init examples/walk .local/demo
.local/bin/spheredim serve .local/demo
```

Open [SphereDim](http://127.0.0.1:5189/) in your browser. In **Graph**, select **Points** under **Input scene**. Drag to orbit the knot. Choose **Follow track** and step through the camera positions.

### Add a measurement

Does the camera end up where it started? An agent can answer this by adding a computation to the project. The [camera track example](examples/track.proto.json) shows the project definition it could write.

Stop the server, then run the following commands. Only run project definitions you trust. Their commands run with your local permissions.

```sh
.local/bin/spheredim add-graph .local/demo examples/track.proto.json
.local/bin/spheredim plan .local/demo measure
.local/bin/spheredim run .local/demo measure
.local/bin/spheredim serve .local/demo
```

Refresh the browser. In **Graph**, open **Track report** under **Measure camera track**. The camera traveled about 23.44 scene units over 81 samples. The distance between its first and last positions is zero, so the track forms a closed loop.

The **graph** shows how the steps connect. In this example, a line connects the camera positions from **Input scene** to **Measure camera track**. The `plan` command showed which file would supply those positions. The `run` command ran the measurement and saved a checkpoint linking the report to its inputs. You can find it in **History**.

## Reconstruct your own scan

After building SphereDim, choose a [reconstruction recipe](adapters) that matches your recording. Each lists the additional software and data it needs.

- The [iOS recipe](adapters/ios) takes a 3D Scanner App backup ZIP with original photos, depth maps and camera poses. A depth map records distances from the camera. A camera pose records its position and orientation. You can combine the depth maps into a triangle mesh, a surface made of connected triangles. You can also use 3D Gaussian Splatting to render new views from the photos.
- The [Insta360 X5 recipe](adapters/walk) takes a dual-stream recording and an existing calibration and camera trajectory for that recording. It assumes you have already estimated how the camera moved.

If you have only a folder of photos, neither recipe can reconstruct it directly. You can [define a project](docs/reference.md#extend-the-project) that runs your own photogrammetry tools.

## Further reading

- [Viewer controls](docs/reference.md#explore-a-reconstruction) cover camera tracks, photo comparisons and recording a path through the scene.
- [Reconstruction techniques](docs/techniques/README.md) explain how to investigate missing surfaces, moving objects and floating Gaussians.
- [Project reference](docs/reference.md) covers build options, custom processing steps, viewers and storage management.
