# The missing lightweight Insta360 viewer

A fast, simple, reliable way to explore 360° photos and videos directly from your SD card.
**No project to create. No footage to import.**

- **[Viewer for Linux](src/viewer/README.md#linux-viewer)** — Open X5 photos and dual-track video on Wayland or X11, use VA-API hardware decoding and explore the sphere with OpenGL.
- **[Viewer for macOS](src/viewer/README.md#macos-viewer)** — Look around while a video plays, pause to frame a shot, adjust
  light and color, then save a JPEG or export the full sphere.
- **[Viewer for iPhone and iPad](src/viewer/ios/README.md)** — Browse an SD card or open media from Files.
  Pan and zoom in the app or use the bundled Quick Look preview and thumbnail extensions.
- **[Finder integrations](src/plugins/macos-quicklook/README.md)** — Browse thumbnails for INSP, INSV and LRV files.
  Press **Space** to pan, zoom and scrub through a clip in Quick Look.
- **[Cross-platform batch CLI](docs/CLI.md)** — Stitch a folder of recordings into 360° JPEGs and MP4s, extract
  motion data as CSV and inspect camera metadata as JSON.

[Build the Linux Viewer](src/viewer/README.md#linux-viewer) · [Install Viewer and Quick Look on macOS](#install-on-macos) · [Run the CLI](#batch-processing-on-macos-linux-and-windows)

![Venice at sunset in Look Around, with the filmstrip, projection slider and orientation cube visible](docs/screenshots/waterfront.jpg)

## Find a shot

The controls below describe macOS. See [Linux controls and acceleration](src/viewer/README.md#linux-viewer) for the Linux version.

Drag an `.insp` photo or `.insv` video onto Viewer, or press **⌘O**. You can also open an `.lrv` proxy without its
original. Already have a stitched panorama from another camera? Open the 2:1 JPEG, MP4 or MOV directly.

| To do this | In Viewer |
| --- | --- |
| Browse the folder | Press **B** for the filmstrip, then **[** or **]** to change files. |
| Find a frame | Press **Space** to play or pause. Drag the timeline or use **←** and **→** to skip five seconds. |
| Look around | Drag or pan with two fingers. Pinch or use the mouse wheel to zoom. Double-click to reset. |
| See what’s behind you | Press **P** for the entire panorama. Press it again to return to your framing. |
| Level the shot by hand | Drag the ring around the cube to roll the view. Press **C** to hide the cube. |
| Check capture details | Press **I** for file info. For geotagged shots, Viewer requests a map from Apple Maps. |

Viewer and Quick Look play video silently. A full 360° video export keeps the original audio.

## Choose what moves

On a dual-lens original, press **V** to compare the raw lenses with the stitched image. Try **Horizon** for a walk where
you want to follow turns while keeping the ground level. Use **Full Lock** to keep looking in the same direction
as the camera turns, or **Off** to follow all camera motion. Use **Angle trim** to correct a slight tilt.

Drag the projection slider from **Linear** toward **Wide** to fit more of the scene. Try **Planet** to wrap the
ground into a small world, or **Ball** to fit the sphere inside a circle. You can change the view while paused.

## Adjust light and color

Press **A**. For a sunset, try lowering **Highlights** to bring out the sky, then raise **Shadows** to reveal the
foreground. Switch between **Original** and **Adjusted** to compare. Double-click a slider to reset it.

![Adjustments for a dusk landscape, showing contrast, highlights, shadows and vibrance beside the photo](docs/screenshots/adjustments.jpg)

Viewer remembers the framing and adjustments for each file until you close the window. Your originals stay unchanged.
Export anything you want to keep before you quit.

## Save a frame or the full sphere

Press **E**. The menu shows the pixel dimensions of each JPEG before you save. Select **Adjusted** first if you want
your light and color changes in the result.

- **Save view at source detail** estimates the available detail at the center of the frame. A wide shot can be larger
  than the window. A tight zoom can be smaller.
- **Save view at window size** saves the framing at the screen’s pixel resolution, including Retina scaling.
- **Export full panorama** or **Export 360°** stitches both lenses into a 2:1 JPEG or MP4 with 360° metadata.
  These exports include the whole scene, regardless of your zoom or projection. Video export is full-sphere only.

![The Venice panorama in Tiny Planet, with the Export menu comparing source detail and window size](docs/screenshots/planet.jpg)

## Install on macOS

Build from source on a Metal-capable Mac with Xcode, current stable [Rust](https://rustup.rs/),
[uv](https://docs.astral.sh/uv/), Python 3.11 or later, and [FFmpeg](https://ffmpeg.org/) with `ffprobe`, HEVC
decoding and libx264. Open Xcode once to finish setting it up. The first build downloads dependencies.

```sh
git clone --filter=blob:none --sparse https://github.com/NonLogicalDev/misc.experiments.git
cd misc.experiments
git sparse-checkout set projects/util.insta-360-ops
cd projects/util.insta-360-ops
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
./scripts/insta360.py view --bundle
open build
```

Move **Insta360 Viewer.app** from the build folder to **Applications** and open it. To make it the default, select
an INSP file in Finder and choose **Get Info → Open with → Insta360 Viewer → Change All**. Repeat for INSV if desired.
The app remembers where it found FFmpeg and ffprobe. Rebuild it if you move those tools.

### Optional Finder previews and thumbnails

In the same terminal, run the following commands.

```sh
./src/plugins/macos-quicklook/build.sh
open build/quicklook
```

Move **Insta360 Quick Look.app** to **Applications** and open it once. If Space still opens a different preview,
check the Quick Look extensions in System Settings. See the [Finder guide](src/plugins/macos-quicklook/README.md)
for registration checks.

## Batch processing on macOS, Linux and Windows

The command-line tool runs independently of Viewer and Finder. Install [Rust](https://rustup.rs/) and
[FFmpeg](https://ffmpeg.org/) with `ffprobe`, HEVC decoding and libx264. From `projects/util.insta-360-ops`,
replace the example filenames with your own and run this command.

```sh
cargo run --locked --release -p insta360-ops -- export --out panoramas photo.insp clip.insv
```

Each shot gets its own folder. The stitched photo or video goes alongside camera metadata and CSV files with
frame times, sensor readings and estimated orientation. Existing output folders stay untouched.

- [Export a whole folder](docs/CLI.md#inspect-and-export) or choose the output resolution and stabilization.
- [Check a DCIM folder](docs/DCIM.md) for missing files, proxies and index mismatches without changing the card.
- [Set a GPS location](docs/GPS.md) on copies of your shots outside the camera card.

## Camera compatibility

Viewer can reframe stitched 2:1 media from any camera. For 360° originals, keep the camera filenames intact.

| Camera | What to open | Verification |
| --- | --- | --- |
| X5 | One dual-track INSV or dual-fisheye INSP | Tested with original footage |
| X4 | One INSV with two square video tracks, or a dual-fisheye INSP | Experimental, synthetic tests only |
| X3 | Either file of a matching `_00_` and `_10_` INSV pair, or a dual-fisheye INSP | Experimental, synthetic tests only |

Keep both X3 files in the same folder. Viewer groups them as one shot. Batch export also processes the pair once.
If Finder can only read one lens, open the shot in Viewer. Single-track widescreen X3 clips are unsupported.

Stitching requires [dual-lens calibration](docs/FORMAT.md). Close objects can ghost at the seam.
[Stabilization](docs/MOTION.md) needs usable motion data and heading can drift on long clips. On X3 and X4, check
the seam and horizon before exporting a batch. GPS editing and camera catalog checks remain specific to X5.

The screenshots use stitched panoramas from [Poly Haven](https://polyhaven.com/license) under CC0.
[Venice Sunset](https://polyhaven.com/a/venice_sunset) is by Greg Zaal.
[Qwantani Dusk 2](https://polyhaven.com/a/qwantani_dusk_2) was photographed by Greg Zaal and processed by Jarod Guest.
