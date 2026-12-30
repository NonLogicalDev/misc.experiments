# Insta360 X5

See [Reconstruct a scene from Insta360 X5 video](../../../docs/techniques/10-insta360-x5.md) for the camera model, calibration checks and results from the walk.

This adapter repeats the eight-pass experiment on the original recording. It reuses the saved camera solve, lens calibration, operator masks and sparse landmarks. FFmpeg decodes both physical lenses at 516 selected positions. Each lens keeps its own optical center and 4096 × 2048 spherical image. Pixels outside that lens’s mask stay black. There is no stitched panorama or synthetic camera.

The trainer starts from sparse landmarks and fits a fresh model. It trains on 1,012 observations and scores the other 20. The original pose solve included those 20 observations, so the scores measure image reconstruction at known poses.

The [project recipe](../README.md#insta360-x5) opens the paged result in **Scene**. The USD stage `scene.usda` references `preview.rad` through the `preview` port. **Splats** opens the same file directly. The recipe keeps the camera track separate so you can attach your own.

## Run on a worker

Install FFmpeg, UV and the Vulkan build of Spirula. The command below assumes UV has already cached the Python dependencies pinned in `walk.py`. Run from a new attempt directory with the script and original dual-stream recording staged under `inputs/`.

```sh
uv run --offline --script inputs/walk.py rebuild \
  --video inputs/walk.insv \
  --reference "$REFERENCE" \
  --rig "$RIG" \
  --trainer "$SPIRULA" \
  --work scratch
```

- `REFERENCE` contains `calibration.json`, `full/sparse.ply`, `walk4k/manifest.json` and `walk4k/sparse/0/`.
- `RIG` points to the accepted dataset with `sparse/0/` and `masks/`. Keep the masks available throughout training. The adapter links to their directory and checks every mask against the manifest.
- `SPIRULA` points to the trainer executable. Use `--device` to change the default Radeon RX 7900 XTX device.

Use `probe` with a separate scratch directory to verify the first pair without training. The adapter compares encoded PNG hashes against the reference, so even a change in PNG compression can cause a mismatch. For separate stages run `prepare` followed by `fit` with the same paths. Preparation creates a fresh image directory and refuses to overwrite it.

The previous eight-pass run used about 5.3 GiB for the projected images and 2 GiB for the final fit and evaluation. Allow additional space while replacing a checkpoint. Spirula saves every 2,024 steps and retains only its latest checkpoint. Copy a preview before the next save if it needs to persist.

The adapter moves the final model to `outputs/splat.ply` and the first evaluation render to `outputs/eval.png`. It writes the trainer’s scores, source hashes, mask counts and schedule to `outputs/metrics.json`. The command line and input provenance in `scratch/` contain local paths.

## Compare lens offsets

The angle between the lenses and the direction from one lens center to the other describe different parts of the rig. A solve can recover opposite viewing directions while placing one center too far to the side. The following experiment takes the center direction from a fixed rig calibration. It preserves the solved separation in scene units, the relative rotation, and the image split. Use a calibration expressed in the same camera coordinates as the spherical images.

```sh
uv run --script addons/adapters/insta-360/refit_rig.py \
  "$RIG/sparse/0/images.txt" "$FIXED_RIG_JSON" .local/refit \
  --patches "$REFERENCE/walk4k/patches"
uv run --script addons/adapters/insta-360/track.py .local/refit/images.txt .local/refit/track.json \
  --timestamps "$REFERENCE/walk4k/poses.json"
```

Omit `--patches` to change the baseline alone. With patches, the script adjusts both cameras together at each supported training position. It expects the temporal patch archives from the same original solve, with frame pairs, landmark IDs, flow residuals and their derivatives. The comparison holds out one fifth of landmark IDs. These linearized residuals measure local motion consistency. Evaluate the resulting splats separately.

Add `--poses .local/refit/images.txt` to the rebuild command. Add `--reuse-images` when the original images are still in the rig folder. The adapter verifies image and mask hashes before reusing them. Preserve the earlier fit and use a separate attempt. For the graph, bind the new pose file to `poses` and the comparison report to `comparison`. Point a separate viewer at the new track and preview checkpoint.

```sh
uv run --script addons/adapters/insta-360/compare_fits.py "$ORIGINAL_ATTEMPT" "$REFIT_ATTEMPT"
```

This checks that both fits used identical evaluation photographs and masks. It compares squared RGB error and edge agreement within two pixels. The scores exclude the mask border and weight pixels by spherical area.

## Trace a completed fit

The Operations graph shows which observations produced the latest published preview. It links the preview receipt to the training receipt by the exact PLY artifact they share. Earlier nodes expose the saved calibration, sparse reconstruction, frame choices, operator masks and pose estimates. When the training receipt includes a replacement pose file, the graph also shows the baseline correction. Keep the original and updated tracks in the workspace for that comparison.

Run from the SphereDim v2 directory. Set `PROJECT` to the initialized walk project. Its workspace must already reference the matching camera track in a ModelPanel. Set `REFERENCE` to the original experiment folder with the full solve and `walk4k/` reports.

```sh
uv run --offline --script addons/adapters/insta-360/operations.py \
  --cli .local/bin/spheredim --project "$PROJECT" \
  --reference "$REFERENCE" --out .local/walk-operations.proto.json
.local/bin/spheredim add-graph "$PROJECT" .local/walk-operations.proto.json
```

The script verifies the recording, calibration, sparse landmarks, rig poses and manifest against the training metadata. It imports small supporting files with `add-asset` and writes the next Operations revision. Run `add-graph` once to publish that revision. The script leaves the original jobs and checkpoints intact.

## Stage reference photos

Set `CAMERA_ID` to the track artifact ID used by the viewer. The rig folder must still contain the accepted 4K images and their COLMAP poses.

```sh
TRACK=$(.local/bin/spheredim locate "$PROJECT" "$CAMERA_ID")
uv run --offline --script addons/adapters/insta-360/references.py \
  "$TRACK" "$RIG" "$REFERENCE/walk4k/manifest.json" \
  "$PROJECT/references/$CAMERA_ID"
```

The script checks the track against the rig and verifies each lens image against the manifest. The viewer receives one JPEG per camera index. Lens 0 appears on the left and lens 1 on the right. Each half preserves the operator mask.
