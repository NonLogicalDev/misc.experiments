# Insta360 command-line guide

The batch CLI uses Rust and FFmpeg. Build it separately on macOS, Linux or Windows with
[these prerequisites](../README.md#batch-processing-on-macos-linux-and-windows). You can skip Xcode and the Mac apps.

From `projects/util.insta-360-ops`, try the following commands. Replace the example paths with your files.

```sh
cargo run --release --locked -p insta360-ops -- --help
cargo run --release --locked -p insta360-ops -- inspect clip.insv
cargo run --release --locked -p insta360-ops -- export --out panoramas clip.insv photo.insp
```

The compiled executable is `build/target/release/insta360-ops` (`insta360-ops.exe` on Windows). Run it directly
in place of `just insta360` in the examples below. The `view` launcher supports [Linux](../src/viewer/README.md#linux-viewer) and macOS.

### Optional shortcuts for macOS and Linux

Run the shell examples from the repository root with [just](https://just.systems/) and [uv](https://docs.astral.sh/uv/).
The recipe runs inside
`projects/util.insta-360-ops`, so use absolute paths for camera files and output folders. To skip just,
run `./scripts/insta360.py` in the project directory in place of `just insta360`.

Use `just insta360 --help` to list commands.

## Check a card and edit shot locations

[Doctor](DCIM.md) checks both X5 camera catalogs, the original files and their LRV pairs without writing.
[GPS editing](GPS.md) sets a static location in the camera metadata and EXIF or QuickTime tags. Use signed
decimal degrees. The following sample writes a new file outside the card. For a backed-up standalone edit, use
`--in-place` instead of `--out`.

```sh
card="/Volumes/Insta360 X5/DCIM/Camera01"
just insta360 doctor "/Volumes/Insta360 X5/DCIM"
just insta360 gps show "$card"/IMG*093.insp
just insta360 gps set --lat 48.85837 --lon 2.29448 --out "$HOME/Movies/Located" "$card"/IMG*093.insp
```

## Inspect and export

These examples use the paths and lowercase suffixes on the sample card. Run from the repository root in zsh or Bash.
Start with a short recording. The CLI processes every input in order and does not overwrite existing output folders.

```sh
card="/Volumes/Insta360 X5/DCIM/Camera01"
just insta360 inspect "$card"/VID*099.insv
just insta360 view "$card"/VID*099.insv
just insta360 export --width 2048 --out "$HOME/Movies/X5-test" "$card"/VID*099.insv "$card"/IMG*093.insp
```

For a batch, pass all desired files to one command. Omitting `--width` uses the combined width of the two lenses.
A full card can require substantial disk space and CPU time. The tool does not estimate free space or merge split clips.

```sh
just insta360 export --out "$HOME/Movies/X5" "$card"/VID*.insv "$card"/IMG*.insp
```

Each source gets a directory named after the input stem. An `.incomplete` file marks an interrupted or failed job.
Use a different output directory for a retry. The CLI continues the batch and exits with an error if any source fails.

| File | Contents |
| --- | --- |
| `panorama.jpg` | 2:1 JPEG with [GPano XMP](https://developers.google.com/streetview/spherical-metadata). |
| `panorama.mp4` | 2:1 H.264 or HEVC video, source AAC audio and [Spherical Video v2](https://github.com/google/spatial-media/blob/master/docs/spherical-video-v2-rfc.md) metadata. |
| `frames.csv` | One row per displayed frame with output time, camera time, exposure when available and estimated quaternion. |
| `motion.csv` | Every accelerometer and gyro sample, including pre-roll, physical units and estimated orientation. |
| `metadata.json` | Output settings, input tracks, trailer directory and selected decoded camera metadata. |

The default export compensates for roll, pitch and heading changes. Use `--horizon-locked` to keep horizontal turns
or `--camera-frame` to stitch without orientation correction. All three preserve the original pose in CSV sidecars
when available. Applying the pose twice would overcorrect the view.

### X3 and X4 originals

X4 footage needs both square video tracks in one INSV. For an X3 pair, keep both files together and pass either
filename to `export`. A wildcard that includes both files exports the shot once under the `_00_` name. Use the
`_00_` file for `inspect`, `extract` and `motion` because the companion may have no camera metadata.

If the camera recorded usable calibration but motion or exposure data is unavailable, export without stabilization.
The CLI records the reason in `metadata.json` and omits both CSV files.

```sh
just insta360 export --camera-frame --out panoramas VID_20240102_123456_00_007.insv
```

X3 and X4 support is experimental. Verify a short clip before processing a folder.

Use `export --stitch` to choose how the lenses meet. The default is `feather`. Other choices are `optical-flow`,
`hard-cut`, `no-fill` and `no-fill-soft`. The last two leave a black strip with sharp or softened edges.
See [Compare seams](../src/viewer/README.md#compare-seams) for examples of when to use each method.

Use `export --hardware` for HEVC decoding and encoding through VA-API on Linux or VideoToolbox on macOS. The CLI stitches on the CPU. Linux requires FFmpeg with `hevc_vaapi` and a driver that supports the output resolution. Linux uses `/dev/dri/renderD128` by default. Set `INSTA360_VAAPI_DEVICE` to choose another node. Omit `--hardware` for software H.264 encoding.
Hardware startup costs can outweigh the speedup on short clips. Photo exports are unchanged.
See [motion and timing](MOTION.md) for coordinates and [the format notes](FORMAT.md) for calibration.

These commands write to stdout. Redirections use the calling shell's directory. Binary records can contain device
identifiers and location data. Keep originals for future processing.

```sh
just insta360 motion "$card"/VID*099.insv > motion.csv
just insta360 extract "$card"/VID*099.insv 1 > metadata.pb
just insta360 preview "$card"/IMG*093.insp > camera-preview.jpg
just insta360 preview "$card"/VID*112.insv --time 5 --width 2048 > frame.jpg
```

At zero seconds `preview` reads the camera poster unless you add `--render`. Other times use the calibrated renderer.
Use `stream` to pipe stitched motion JPEG to another program.

## Scope and quality

- Stitching accepts [these layouts](../README.md#camera-compatibility) with AVC or HEVC lens tracks or dual-fisheye
  JPEG photos. Use `inspect`, `extract` and `motion` for ordinary MP4, JPEG and LRV files with compatible metadata.
- The fixed overlap can show ghosting, particularly near hands, close objects, the tripod and unequal lens exposures.
  Optical Flow estimates local shifts independently for each frame and can flicker. The renderer uses 8-bit color
  and omits HDR fusion and rolling shutter correction.
- Orientation comes from the measured inertial data. Tilt can be off by several degrees. Heading is relative and can
  drift over a long recording. No proprietary FlowState solution or compass heading is claimed.

## Project layout

The [Cargo workspace](../Cargo.toml) builds the CLI, desktop Viewer and Apple bridge against [`insta360-core`](../src/core/src/lib.rs).
The shared crate reads v3 trailers and sensor data, aligns motion to exposures, calibrates the lenses and renders panoramas.

| Directory | Responsibility |
| --- | --- |
| [src/cli](../src/cli/src/main.rs) | Parse commands, write previews to stdout and manage batch exports. |
| [src/viewer](../src/viewer/README.md) | Run the macOS or Linux window, pace playback and project panoramas into the current view. |
| [src/viewer/ios](../src/viewer/ios/README.md) | Browse folders and open media on iPhone and iPad. |
| [src/core/apple](../src/core/apple/) | Share camera metadata, AVFoundation readers, Metal projections and thumbnail decoding across Apple targets. |
| [src/plugins/ios-quicklook](../src/plugins/ios-quicklook/) | Register Files previews and thumbnails in the iOS app. |
| [src/plugins/macos-quicklook](../src/plugins/macos-quicklook/README.md) | Build Finder previews and thumbnails with Swift, Metal and a Rust bridge. |

The [launcher](../scripts/insta360.py) builds only the requested executable. Generated files stay under `build/`.

## Build and test

Use uv, Python 3.11+, current stable Rust and FFmpeg with ffprobe, HEVC decoding and libx264 encoding. The Mac builds
also use Swift and the Apple SDK. The first build can download crates. Media stays local.

```sh
cd projects/util.insta-360-ops
./scripts/insta360.py --help
./scripts/insta360.py view --bundle
./src/plugins/macos-quicklook/build.sh
export CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
cargo fmt --all --check
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
uv run --locked python -m unittest discover -s tests
./src/plugins/macos-quicklook/test.sh
```

The viewer bundle links the decoder and remembers where it found FFmpeg and ffprobe. Rebuild after moving those tools.
See [viewer development](../src/viewer/README.md) for the optional playback test with real files.
