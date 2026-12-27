# Rebuild the X5 walk

This adapter repeats the eight-pass experiment on the original recording. It reuses the saved camera solve, lens calibration, operator masks and sparse landmarks. FFmpeg decodes both physical lenses at 516 selected positions. Each lens keeps its own optical center and 4096 × 2048 spherical image. Pixels outside that lens’s mask stay black. There is no stitched panorama or synthetic camera.

The trainer starts from sparse landmarks and fits a fresh model. It trains on 1,012 observations and scores the other 20. The original pose solve included those 20 observations, so the scores measure image reconstruction at known poses.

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
