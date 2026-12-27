# Local reconstruction viewer

Set `SPHEREDIM_STATE` to an atomically published JSON state file and run `./serve-local.sh`. The service binds to `127.0.0.1:5178`; set `SPHEREDIM_PORT` to change the port. Paths in the state resolve relative to the state file. The viewer rereads it for each request and retains the last valid snapshot during a partial write. No recording is uploaded.

The version 1 state contains `trajectory` (`poses`, `points`, and optional `filter` with `cutIndex`, `timeSeconds`, and `reason`), `artifacts` (`splat`, `dense`, and `mesh` descriptors), `reference` (`file` and `label`), `up`, `stages`, `currentActivity` (the selected stage array index or null), `logs` (named file descriptors), and optional `details` strings. A splat descriptor may include `file`, `transform`, `run`, and `checkpoint`; a dense descriptor may include `file`, `label`, and `space` (`train` or `world`). The pose file contains `frames` with `world_from_camera` 3×4 matrices and optional `time_seconds`. The producer owns filtering decisions, stage descriptions, and artifact selection; the viewer does not infer them from a particular run. Missing optional fields are allowed.

For a model on another machine, forward its file server to a local port. In the trusted state file, set `artifacts.splat.remoteUrl` to `http://127.0.0.1:PORT/RUN/splat.ply` and omit `file`. Use an unprivileged port and a lowercase run name with letters, digits and hyphens. Supply `bytes` to check the published size and update `checkpoint` or the URL for each new model. The server checks availability with HEAD and streams byte ranges through the usual viewer endpoint.

The header shows the selected reconstruction and the current job separately. Choose a representation beside Copy view. Scrub the timeline by dragging it or using the arrow keys. Follow Track places the camera at the selected sample and keeps the viewing direction. Use Scene controls to change rotation, speed and point size, or hide the path and grid under View options.

Drag with one or two fingers to rotate. Point View keeps the camera in place. Pivot View rotates around the pivot. Pinch, mouse-wheel zoom and the Field of view slider adjust the vertical viewing angle without moving the camera. Reset restores 55°. Use the eye on the timeline to hide the camera track and keep scrubbing.

The bottom dock opens on desktop. Current job shows the selected stage and its log tail. History lists stages and details for the selected reconstruction. Logs lets you switch sources. On smaller screens, select a dock tab to expand it. The header meter stays visible when the dock is closed.

### Job measurements

A stage may include a `unit` and a `job` object. Set `job.log` to a name in `logs`. Use numeric seconds for `elapsedSeconds` and `etaSeconds`, a pixel pair for `resolution`, and the selected device name for `gpu`. For splat training, publish `splats`, a series of measured `{step, splats}` samples in `samples`, and the next scheduled step in `nextPreview`. Set `checkpoint` only after verifying the saved model. Omit unavailable values. The scene's own `artifacts.splat.checkpoint` identifies the displayed model, which can belong to a different run.

The native trainer publishes these measurements when given `--activity-state`. For a multi-scene run, the producer can include the same active stage and log in each profile to keep the job visible while inspecting earlier results. The viewer never combines independent profiles.

The initial `/api/state` response contains a `geometryVersion`. Subsequent requests can send that value in the `geometry` query parameter. A matching version omits the unchanged point and camera arrays. A changed scene, trajectory cutoff, pose file or point cloud triggers a complete response.

`tools/run-state/publish.mjs` adapts the existing legacy run configuration and progress files to this contract. Run `node ../run-state/publish.mjs legacy.json viewer-state.json --watch` from this directory to refresh it every two seconds. The adapter selects available artifacts and computes the trajectory filter; it atomically replaces the published state. Run it once without `--watch` for a snapshot. The adapter configuration may include `extraStages`, an ordered array of `{ "name": "Source alignment and color", "statusFile": "source-alignment-status.json", "logFile": "source-alignment.log" }` records; `logFile` is optional. Paths resolve relative to the configuration file. Each status file is a JSON object with `status` (for example `running`, `complete`, or `blocked`) and optional `stage`, `current` (or `done`), `total`, `eta_seconds`, and `error`. Publish status files atomically; omit progress counts when they are not measured. Extra stages appear before legacy stages and can become the current activity.

Run `npm test` for the viewer tests and `npm run build` for the production bundle.

A state file can instead be an explicit catalog, for example:

```json
{"version":1,"currentScene":"survey","scenes":[{"id":"survey","label":"Current survey","stateFile":"survey/viewer-state.json"},{"id":"archive","label":"Earlier result","stateFile":"archive/state.json"}]}
```

Each profile is an independent version 1 state file. Paths within it resolve relative to that profile; `stateFile` resolves relative to the catalog. The selected scene supplies its own trajectory, artifacts, reference, activity, and logs. Update the catalog to add or reorder scenes or change the default; no viewer restart is required. Unknown scene IDs are rejected.

## LAN access

Set `SPHEREDIM_HOST=0.0.0.0` when starting the viewer to serve the same state directly on the local network. Open `http://<computer-LAN-address>:5178/` from another device. The default host remains `127.0.0.1`; no pairing proxy is needed.

### Initial view

A scene state may provide `initialView` containing the JSON object from Copy view info (omit its introductory text). The viewer validates it and applies it once when entering that scene. Scene transforms remain authoritative. Follow Track uses the selected recorded position and the supplied orientation; an out-of-range track index is ignored with the entire initial view. These initial control and alignment settings persist like ordinary viewer controls when changing scenes. Without this field the normal scene and camera behavior applies.

### Display parity fixture

`/parity-fixture.html` is a display-only comparison fixture using the viewer's installed Spark renderer. Supply a URL-encoded JSON object in the fragment with `scene` (a catalog scene ID) and `matrix` (16 finite numbers, row-major OpenGL camera-to-world). Keep private case values outside the repository. The scene must point to the PLY being compared; check its hash and transform separately.

The fixture renders 512×512 pixels at DPR 1 with a 55° vertical field of view, near/far 0.1/1000, black background, Spark defaults, sRGB output and ACES filmic tone mapping. Wait for `Ready` after 180 frames before capturing the canvas. It uses the standard viewer PLY endpoint and does not apply scene gravity alignment or the scene transform; supply a camera and model in the same coordinate frame. The fixture omits the app's controls, overlays and adaptive DPR, so matching it does not establish full-app parity. Native and Spark color, encoding and filtering may still differ.

### Follow Track reference

The resizable Reference frame panel reads the selected camera sample. For an X5 rig it matches the viewer’s rotation, field of view and aspect ratio. Choose 360° for the whole panorama. In Free Roam the reference stays at the selected sample even when you move away.

For a synchronized, constant-rate dual-stream INSV, set the following fields in the scene profile. Relative paths resolve alongside that profile.

```json
{
  "trajectory": { "poses": "poses.json" },
  "reference": {
    "file": "recording.insv",
    "dataset": "training",
    "calibration": "calibration.json"
  }
}
```

The local server needs FFmpeg, ffprobe and uv. Prepare the offline environment once with `uv run --no-project --python 3.14 --with numpy==2.5.4 --with scipy==1.18.1 --with opencv-python-headless==5.0.0.93 python -V`. The dataset must contain the native spherical lens images, masks and sparse/0/images.txt with frame numbers and lens indexes in the filenames. The pose file must use the same Z-up frame and include fps and source_frame. The calibration file supplies both lens models.

When the recording is mounted the server seeks both lens streams to the requested timestamp, projects observed pixels with the recorded calibration and applies the training masks. When unmounted it reads the prepared lens images instead. The server keeps twelve recent previews in memory. Changing direction or zoom only reprojects the current texture. Overlapping views use one lens per ray, so near objects can show parallax at the seam.

For an existing panoramic MP4, set only reference.file and optionally reference.label. The viewer seeks by timestamp and displays the full video frame.

## Streaming a large walk

Use a single RAD file for large scenes. Spark fetches the first coarse level and requests more detail as the camera moves. The viewer targets two million visible splats when a hierarchy is available. On eligible non-touch desktop systems with sufficient reported memory and WebGL array layers, the viewer retains up to 384 pages instead of Spark’s default 256. The larger cache uses more memory and can reduce re-fetching when revisiting a view. Other devices keep Spark’s defaults. While moving, the viewer temporarily lowers the splat target and limits sort frequency. After movement settles, it restores the full target and normal sort cadence.

For the [Spark 2.4 converter](https://github.com/sparkjsdev/spark/tree/v2.4.0/rust/build-lod), run the following from a checkout of that release with Rust installed. Use an absolute path to a finished checkpoint.

```sh
cargo run --release --locked --manifest-path rust/build-lod/Cargo.toml -- --quality --rad /path/to/splat.ply
```

After the converter finishes, set `artifacts.splat.radFile` in the scene state to the resulting `splat-lod.rad`. The API serves byte ranges from one file. It requires the single-file format.

For smaller scenes, run the following from the viewer directory and set `artifacts.splat.spzFile` to the output. SPZ compresses the whole model and keeps all splats.

```sh
node encode-preview.mjs /path/to/splat.ply /path/to/preview.spz
```

Paths resolve relative to the scene state. The viewer uses the first available file in this order — RAD, SPZ, PLY. When a PLY has more than two million splats, Spark builds the hierarchy in the browser. This can slow the first load.

Publish complete files atomically and update the state after publication. Each file version has its own URL. Replacing a file invalidates the old version. The browser may cache versioned local files and remote PLY responses with a strong ETag. Unchanged status requests return HTTP 304, and the client only requests new geometry when it changes.

For LAN viewing, build the frontend on the same machine as the scene. This keeps the development dependencies off the network. Both servers use the same status, model and reference frame APIs.

```sh
npm run build
SPHEREDIM_STATE=/path/to/viewer-state.json SPHEREDIM_HOST=0.0.0.0 SPHEREDIM_PORT=5179 \
  npx vite preview --configLoader runner
```

## Comparing approaches

The **Compare** tab appears when the selected scene provides a `comparisons` array. Put runs in the same group only when they use the same evaluation frames, masks, resolution and scoring method. Use the first row as the baseline. Order the remaining rows to show the effect of each change. The bars show percentage change from the baseline. The last column compares each row with the preceding one.

```json
{
  "comparisons": [
    {
      "label": "Matched views",
      "note": "Both models were scored on the same held-out frames.",
      "metrics": [
        {"label": "Edge error", "higherBetter": false},
        {"label": "Edge F1 (%)", "higherBetter": true}
      ],
      "rows": [
        {"label": "Initial", "values": [100, 65]},
        {"label": "Refined", "values": [90, 72]},
        {"label": "Next", "values": [null, null], "status": "Evaluating"}
      ]
    }
  ]
}
```

Each value corresponds to the metric at the same index. Use `null` for unavailable scores. A zero or missing baseline leaves the percentage undefined. Negative changes indicate an improvement for error metrics. Positive changes indicate an improvement for metrics such as F1.

**Current job** also offers a training loss plot when `stage.job.loss` is available. The native producer reads the trainer's RGB loss, computes a trailing mean over up to ten observations and estimates the change per 1,000 steps from two consecutive windows of ten observations each. The initial placeholder with zero SSIM and PSNR is excluded. Use the held-out comparison to judge how well the model reproduces unseen frames.
