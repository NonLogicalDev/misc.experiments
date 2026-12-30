# 3D Scanner App for iOS

Build a metric scene from a 3D Scanner App ZIP. Supply a fresh output directory. The script reads frame metadata, depth, confidence and original JPEGs directly from the archive. It ignores all exported models.

```sh
uv run --script addons/adapters/ios-3d-scanner/prepare.py inputs/scan.zip outputs --layout addons/adapters/ios-3d-scanner/fuse.usda
```

Add `--limit 36` to try the first 36 depth frames. By default, the full run uses every depth frame. Only frames with an original JPEG contribute color or become training cameras.

| Output | Contents |
| --- | --- |
| `scene.usda` | With `--layout`, a USD stage that references the mesh, seed points and camera poses. |
| `mesh.ply` | Binary little-endian triangle mesh with vertex colors. Gray marks vertices without RGB observations. |
| `points.ply` | ASCII colored seeds sampled on a 25 mm grid. Vertices without measured color are excluded. |
| `poses.json` | Photo positions and camera-to-world matrices, in meters with Z up. Camera axes point right, down and forward. |
| `colmap.zip` | Original images under `images/` and a text model under `sparse/0/`. Each camera has its own PINHOLE intrinsics. Seeds come from depth, so the feature observations and tracks are empty. |
| `metrics.json` | Capture counts, mesh size, measured color coverage and adjacent-frame depth agreement. |

The adapter expects row-major ARKit poses, millimeter depth along the optical axis, and confidence levels 0, 1 and 2. It discards level 0, downweights level 1, and rejects depth discontinuities. It fuses signed distances in sparse 15 mm voxels and extracts triangles only where all eight grid corners have support. Use `--voxel` and `--spacing` to change the fusion and seed grids independently, in meters.

The depth check projects high-confidence samples into the next frame for camera movements over 2 cm. It reports absolute depth differences in millimeters at the recorded scale, half scale and double scale. Occlusions can increase these differences. Absolute position accuracy requires an independent reference.

## Refine the camera poses

The project recipe runs `refine.py` before fusion. It matches corners in nearby pictures and revisits, then adjusts the camera poses together using depth and the original ARKit trajectory. It reserves a fifth of the source corners to check the correction. Depth-only frames get interpolated corrections. The scan digest prevents applying the result to a different archive.

```sh
uv run --script addons/adapters/ios-3d-scanner/refine.py inputs/scan.zip corrections.json
uv run --script addons/adapters/ios-3d-scanner/prepare.py inputs/scan.zip outputs --refinement corrections.json
```

To keep the original ARKit poses, use the standalone command at the top. The default training recipe runs 6,000 steps. Add `--detail` to the training command for a 12,000-step fit and `--quality` to the paging command to retain more detail.

## Compare the surface with the trained model

The optional `surface` node chooses a sharp photograph for each patch using depth, viewing angle and distance. It matches each photograph to the measured colors at the same surface points before painting the mesh. Thin Gaussian discs represent the triangles. This can preserve the detail of a framed print, but a missing spoke in the depth scan still leaves a hole. The original JPEGs stay unchanged.

Both `page` and `page-surface` publish a USD scene that references `preview.rad` and uses the `poses` port for camera playback. The `surface` node forwards the calibrated `poses.json` because it joins two checkpoints. This lets you compare both scenes from the same camera positions.

## Fuse an independent camera solution

Use `--solution` to replace the recorded camera poses with an absolute photo reconstruction. The adapter still reads intrinsics, timestamps, confidence, depth and photographs from the ZIP. Use `--refinement` only for corrections relative to the recorded poses.

```sh
uv run --script addons/adapters/ios-3d-scanner/prepare.py inputs/scan.zip outputs --solution inputs/solution.json
```

The solution is a JSON object with `digest` (the lowercase SHA-256 hex digest of the ZIP) and `frames` (one record per solved photo). Each record contains the numeric archive frame `index`, a row-major 3 × 4 `cameraToWorld` matrix and an optional `component` identifier. The first three columns describe the camera’s right, down and forward axes in a Z-up world. The final column gives the camera center in meters. Register all components to the same coordinate system before fusion.

The adapter skips unsolved photos. It interpolates depth-only frames between solved photos up to six frame indices apart within the same component. Omitting all component IDs treats the solution as one component. Check `skipped_photos` and `interpolated_depth_frames` in `metrics.json` for coverage.

Large scenes use overlapping tiles for surface extraction. Adjacent tiles share boundary vertices. If the sparse volume or vertex count reaches its limit, increase `--voxel` or reduce `--far`.

## Regression test

The synthetic scan contains a plane 1.25 m away, one depth-only frame and a strip of low-confidence pixels. The test checks scale, triangle orientation, color, camera coordinates, training images and seed parity. Additional tests check recovery of a known camera offset and exposure correction with outliers and missing color measurements. The independent pose tests cover missing photos, gaps between components, camera interpolation and seams between mesh tiles.

```sh
cd addons/adapters/ios-3d-scanner
uv run --isolated --python 3.12 --with numpy --with opencv-python-headless --with numba --with scipy --with scikit-image python -B -m unittest test_prepare test_solution
```

## Inspect a completed reconstruction

Generate an Operations graph from a local iOS project after fusion, training and paging have completed. The script reads the saved receipts and registers two small PNG plots with `add-asset`. It leaves the graph in a separate file for review.

```sh
uv run --script addons/adapters/ios-3d-scanner/operations.py \
  --cli ./bin/spheredim --project ios --out ios-operations.proto.json
```

The exporter starts at the latest completed `pipeline/page` attempt. Use `--checkpoint ID` to inspect an earlier paged result. It follows parent checkpoints and checks the exact artifact IDs for the archive, COLMAP package, seeds and trained model. This keeps different runs separate.

The nine loader nodes show the source, camera transforms, scale check, depth fusion and mesh extraction, seed sampling, COLMAP export, Gaussian training, held-out evaluation and paging. The camera transform, scale check, seed sampling and COLMAP export happened inside fusion. Evaluation ran inside training. Only the original jobs have execution receipts. The scale check measures alignment and leaves the recorded poses unchanged.

The depth plot compares the median and 90th percentile at each tested scale. The image plot shows one PSNR score per held-out view in evaluation order, before color correction. Both plots use recorded metrics. Rebuilding the graph from the same files reuses identical plot bytes by content ID.

After review, install the resource once with `./bin/spheredim add-graph ios ios-operations.proto.json`. This exporter writes `operations` revision `2`.
