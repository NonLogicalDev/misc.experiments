# iOS RGB-D adapter

Build a metric scene from a 3D Scanner App ZIP. Supply a fresh output directory. The script reads frame metadata, depth, confidence and original JPEGs directly from the archive. It ignores all exported models.

```sh
uv run --script adapters/ios/prepare.py inputs/scan.zip outputs
```

Add `--limit 36` to try the first 36 depth frames. The full run uses every depth frame. Only frames with an original JPEG contribute color or become training cameras.

| Output | Contents |
| --- | --- |
| `mesh.ply` | Binary little-endian triangle mesh with vertex colors. Gray marks vertices without RGB observations. |
| `points.ply` | ASCII colored seeds sampled on a 25 mm grid. Vertices without measured color are excluded. |
| `poses.json` | Photo positions and camera-to-world matrices, in meters with Z up. Camera axes point right, down and forward. |
| `colmap.zip` | Original images under `images/` and a text model under `sparse/0/`. Each camera has its own PINHOLE intrinsics. Seeds come from depth, so the feature observations and tracks are empty. |
| `metrics.json` | Capture counts, mesh size, measured color coverage and adjacent-frame depth agreement. |

The adapter expects row-major ARKit poses, millimeter depth along the optical axis, and confidence levels 0, 1 and 2. It discards level 0, downweights level 1, and rejects depth discontinuities. It fuses signed distances in sparse 15 mm voxels and extracts triangles only where all eight grid corners have support. Use `--voxel` and `--spacing` to change the fusion and seed grids independently, in meters.

The depth check projects high-confidence samples into the next frame for camera movements over 2 cm. It reports absolute depth differences in millimeters at the recorded scale, half scale and double scale. Occlusions can increase these differences. Absolute position accuracy requires an independent reference.

## Regression test

The synthetic scan contains a plane 1.25 m away, one depth-only frame and a strip of low-confidence pixels. The test checks scale, triangle orientation, color, camera coordinates, training images and seed parity.

```sh
uv run --isolated --python 3.12 --with numpy --with opencv-python-headless --with numba --with scipy --with scikit-image python -B adapters/ios/test_prepare.py
```
