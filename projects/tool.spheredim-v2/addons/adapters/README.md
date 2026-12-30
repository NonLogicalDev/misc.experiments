# Reconstruction recipes

From the v2 root, use `go run build.go build --plugins=media,points,usd,web` to view the results of these recipes.

Both projects run the same steps after training. Keep the full Gaussian PLY for export and use Spark's paged RAD representation for interactive viewing. The browser requests ranges as the camera moves.

The host needs uv, [Spirula Studio](../../../tool.spheredim/vendor/spirula-studio) with the matching training options, and Spark 2.4's [build-lod](https://github.com/sparkjsdev/spark/tree/v2.4.0/rust/build-lod) executable on PATH. The walk also needs FFmpeg. Adjust device selection in the project definition before importing it. The walk recipe targets the Radeon RX 7900 XTX used in the experiment.

## 3D Scanner App for iOS

From the v2 root, set `SCAN` to the backup ZIP and run the following in a fresh directory under `.local`.

```sh
mkdir -p .local/scan-input
cp addons/adapters/ios-3d-scanner/project.proto.json addons/adapters/ios-3d-scanner/prepare.py addons/adapters/ios-3d-scanner/refine.py addons/adapters/ios-3d-scanner/surface.py addons/adapters/ios-3d-scanner/train.py addons/adapters/page.py .local/scan-input/
cp "$SCAN" .local/scan-input/scan.zip
.local/bin/spheredim init .local/scan-input .local/scan
.local/bin/spheredim run .local/scan sfm
.local/bin/spheredim run .local/scan fuse
.local/bin/spheredim run .local/scan train
.local/bin/spheredim run .local/scan page
.local/bin/spheredim-viewer .local/scan
```

To compare with photos projected directly onto the measured surface, run `surface` and then `page-surface` after `fuse`. This branch can run independently of `train`.

[Depth fusion](ios-3d-scanner) publishes a colored mesh, calibrated images, camera poses, seed points and a consistency report. The fit reserves every 41st photograph for evaluation. The depth reconstruction and seed colors use the whole capture. The scores therefore describe the photometric fit at known poses.

## Insta360 X5

Set `VIDEO` to the original dual-stream camera recording. Set `REFERENCE` and `RIG` to the saved [calibration and solve](insta-360). The pack operation snapshots the rig, operator masks and sparse landmarks, leaving old trained models behind.

```sh
mkdir -p .local/walk-input
cp addons/adapters/insta-360/project.proto.json addons/adapters/insta-360/walk.py addons/adapters/page.py .local/walk-input/
cp "$VIDEO" .local/walk-input/walk.insv
uv run --script addons/adapters/insta-360/walk.py pack --reference "$REFERENCE" --rig "$RIG" --bundle .local/walk-input/rig.zip
.local/bin/spheredim init .local/walk-input .local/walk
.local/bin/spheredim run .local/walk train
.local/bin/spheredim run .local/walk page
.local/bin/spheredim-viewer .local/walk
```

For a separate camera track, run `uv run --script addons/adapters/insta-360/track.py "$RIG/sparse/0/images.txt" .local/track.json`. Import it with `add-asset` and set a ModelPanel's `cameraArtifactId` to the resulting ID. The track contains the midpoint and both physical camera poses at each timestamp.

The projection and image counts in this recipe reproduce a specific experiment. A new recording requires its own rig solution and sampling manifest. Training starts from the sparse geometry on each run.

## Inspect results

Select a published checkpoint in Graph. The fusion node offers Mesh and Metrics. The training node offers Render and Metrics. The final streaming node offers Splats. Serving can start as soon as the project exists. Activity follows the worker log while nodes run.
