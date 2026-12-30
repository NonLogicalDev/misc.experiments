# Compare layers from three checkpoints

The [USD stage](scene.usda) combines a camera path from checkpoint 1, a point cloud from checkpoint 2 and two Gaussian splat layers from checkpoint 3. Both splat layers use the same 1,800 positions from the [synthetic walk](../walk). One uses the original colors and the other colors each point by height.

Run these commands from `projects/tool.spheredim-v2` with Python 3 and the [SphereDim build tools](../../README.md#build-the-command-line-tools-and-browser-viewer).

```sh
go run build.go build --plugins=usd
demo=$(mktemp -d)
python3 examples/composition/generate.py "$demo/source"
.local/bin/spheredim init "$demo/source" "$demo/project"
.local/bin/spheredim compose "$demo/project" review@1/compare --id review
.local/bin/spheredim-viewer "$demo/project"
```

The `compose` command saves the inputs of **Compare layers** as checkpoint `review`. It reuses the five project artifacts. Open **Compare layers** in checkpoint history or use the [saved scene](http://127.0.0.1:5189/projects/composition/?checkpoint=review&tab=node-compare-0) while the local viewer is running. Hide **Splats · Original colors** and show **Splats · Height** to compare them from the same camera position.

The optional **Point cloud · Artifact server** layer reads `resource:survey/points.ply` when you show it. To try it, follow the [artifact server example](../resources) with `"$demo/project"` as your project. The saved stage keeps the resource URI, so this layer shows the version the server currently provides.
