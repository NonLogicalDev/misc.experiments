# Insta360 Viewer

## Linux Viewer

Use a Wayland or X11 session with desktop OpenGL 3.3 or newer. Build with stable Rust, a C compiler, pkg-config and development files for libavformat, libavcodec, libavutil, libswscale and libepoxy. For example, on Debian or Ubuntu the development packages are `libavformat-dev libavcodec-dev libavutil-dev libswscale-dev libepoxy-dev`. Install a VA-API driver for your GPU. On AMD, use Mesa’s radeonsi driver. The Open and Save dialogs use KDialog or Zenity.

From the [project directory](../../README.md), build once and then open files directly.

```sh
export CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}"
cargo build --locked --release -p insta360-viewer
build/target/release/insta360-viewer /path/to/clip.insv
```

The [Python launcher](../../scripts/insta360.py) also accepts `view /path/to/clip.insv`. On Linux it checks Cargo’s dependency list and skips the build when the inputs are current. Run Cargo explicitly after changing the toolchain, build flags or system libraries.

- **Open** with Ctrl+O or drop a file. Use **[** and **]** to browse related files. Viewer remembers framing and color settings per file during the session.
- **Play** with Space. Drag the timeline or use the arrow keys to skip five seconds. Playback is silent.
- **Look around** by dragging. Scroll to zoom at the pointer. Double-click or press **R** to reset. Press **P** for panorama or **V** for raw lenses. The toolbar offers six projections and Full lock, Horizon and Off stabilization on supported X5 files.
- **Adjust** with **A**, hide controls with **Tab** and toggle full screen with **F**. Press **E** to save a JPEG at the displayed resolution. Choose a new filename.
- Linux uses feather blending. Use the [CLI](../../docs/CLI.md#inspect-and-export) for other stitch modes and full-sphere exports. The Mac filmstrip, map inspector, orientation cube, manual angle trim and source-detail capture are currently macOS features.

### Check acceleration and opening time

The terminal names the OpenGL renderer. The toolbar shows how the current image reached the GPU.

| Display | What happens |
| --- | --- |
| VA-API · DMA-BUF | The shader samples the decoder’s surfaces directly through EGL. Prefer Wayland for this path. |
| VA-API · upload | Hardware decode works, but the driver or window system requires a transfer. |
| Software · upload | FFmpeg decodes on the CPU. OpenGL still projects the image. |
| Embedded preview | The camera’s panorama appears while the original loads. |

The decoder opens the two video tracks together. OpenGL combines lens correction, stabilization, blending, projection and color adjustments in a single draw. Panning and zooming reuse the current textures. Opening a file starts the decoder before the window and shader are ready. Directory scanning waits until after the first image.

For diagnostics, set `INSTA360_VAAPI_DEVICE=/dev/dri/renderD128` to select a render node or `INSTA360_SOFTWARE=1` to force software decoding. To measure the first GPU draw and quit after 60 original frames, run the following command.

```sh
INSTA360_BENCH_FRAMES=60 build/target/release/insta360-viewer /path/to/clip.insv
```

The timer starts when the application opens the file. It includes GPU completion and a center pixel readback. It excludes shared library loading, compositor presentation and monitor latency. A preview gets its own timing when it appears first. For a pixel comparison, also set `INSTA360_BENCH_CAPTURE` to a new JPEG path. This hides the controls and saves the first original frame.

With a real X5 clip, set `X5_VIDEO` to its absolute path and run `cargo test --locked --release -p insta360-viewer -- --ignored` to exercise dual-track seeking and replay.

## macOS Viewer

Open an INSP or INSV from Finder, drag a file onto the window or choose **File → Open**. Press **V** to see the
filmstrip. It includes JPEG, MP4 and MOV files in the same folder. Open an LRV to browse low-resolution proxies separately.

- Choose **All**, **Photos** or **Videos**. Toggle **360°** to narrow any of those groups to spherical shots.
- Use **[** and **]** or the controller D-pad to move between matching files. Filtering keeps the current image on screen.
- Video lengths appear on the thumbnails as Viewer reads them. The first 360° scan can take time on a large card.

Viewer reads JPEG panorama tags and video projection metadata. It treats untagged 2:1 media as spherical, so a flat
2:1 crop can be misidentified. Ordinary photos, videos and cropped GPano images open flat.

## Zoom and defaults

The toolbar shows the current FOV and estimated pixel scale at the center. At **100%**, one decoded pixel spans one
display pixel. Above 100% the value turns amber. Detail varies across wide projections and near seams. For a reduced
video preview, the percentage reflects the decoded preview. Flat views show just the percentage.

- Hover over the readout to see the **1:1** target for this window and lens. Click to match it without changing aim.
- Press **R** to reset. Tap **R** twice within half a second to reset at 100%. Both shortcuts respect the zoom limits.

Choose **Insta360 Viewer → Settings…** or press **⌘,** to set defaults. Changes save automatically across launches.

- **Default stitch mode** sets how the lenses meet on new shots. The initial setting is Feather.
- **Carry over field of view between photos** starts the next new photo with the previous Look Around projection and zoom. Aim, roll and adjustments start fresh. This option starts off.

Revisiting a file restores its own view until you quit Viewer. Press **⌘W** to close Settings and return to the shot.

## Camera files

For an X3 video, keep the `_00_` and `_10_` files together and open either one. For X4, open the single dual-track file.
Both readers are [experimental](../../README.md#camera-compatibility). If motion data is missing, Viewer switches
to an unstabilized stitch.

Press **I** or choose **View → Toggle Metadata** to open the right sidebar. It follows the selected file and shows
available capture details, dimensions, GPS and stream information. Click the folder icon there to reveal the file
in Finder. For a shot with a GPS location, the sidebar requests a map of the area from Apple Maps. Click the map to
open the location in Maps. If the map cannot load, you can still read the coordinates.

## Use a controller

Pair a controller with your Mac and open a shot in **Look Around**.

- Move the **right stick** to look around. A small tilt makes fine adjustments.
- Push the **left stick** up to zoom in or pull down to zoom out.
- Push the **left stick** straight left or right to blend projections. Push farther to move faster.
  Return to center before switching between zoom and projection.
- Press **X** to hide or restore the controls and **Y** to toggle the filmstrip. **B** resets the view.
- Squeeze **LT** to roll the image counterclockwise or **RT** to roll clockwise, just like dragging the gizmo ring.
  Squeeze harder to turn faster. Equal pressure stops the roll.
- Press **A** to play or pause a video. Press it at the end to replay.
- Hold the **left bumper** and tilt the **left stick** left or right to jog backward or forward. Tilt farther for up to 12× speed. Viewer slows the jog when needed to keep motion steady. Center the stick or release the bumper to return to the previous play or pause state. Center the stick before changing projection.
- Hold the **left bumper** and press D-pad left or up to go back five seconds, right or down to go forward.
  Hold the direction to keep seeking. A paused video stays paused.
- Hold the **right bumper** and press **Left** or **Right** on the D-pad to change projection.
- Press **Left** or **Up** on the D-pad for the previous file. Press **Right** or **Down** for the next.
- Hold a direction to browse faster, even with the filmstrip hidden. Viewer speeds up to 24 files per second.
  Release to open the selected original. Holding **[** or **]** on the keyboard works the same way.
- The D-pad switches files during video playback too. Use the keyboard arrows to seek within a video.

## Adjust light and color

Press **A** or click the sliders in the toolbar. **Light** controls exposure (±2 EV), contrast, highlights and shadows.
**Color** controls vibrance, saturation, warmth and tint. Vibrance favors muted colors. Saturation affects all colors.

- Switch between **Original** and **Adjusted** to compare the same framing. Closing the sidebar restores **Adjusted**.
- Double-click a slider or click its value to reset it. **Reset all** clears light and color edits for this shot.
- The viewer remembers each file’s settings until you quit. It leaves the source file untouched.
- Current-view JPEGs and 360° exports use the selected comparison state. Select **Adjusted** to include your edits.
  A 360° export also records active adjustments in `metadata.json`.

## Choose what moves

Open the camera dropdown in the toolbar or press **Shift+V**. You can change four settings on a dual-lens file.

| Setting | Options |
| --- | --- |
| Source | **Raw** shows both fisheyes side by side. **Stitched** joins the lenses into a 360° sphere. |
| Stitching | **Feather**, **Optical Flow**, **Hard Cut** or **No Fill** controls the seam between the two lenses. |
| View | **Look Around** lets you aim inside the sphere. **Panorama** shows the entire sphere in a 2:1 rectangle. |
| Stabilization | **Off** keeps all camera motion. **Horizon** levels the view and follows turns. **Full Lock** also compensates for changes in heading. |

Raw bypasses the other three settings. Switch back to Stitched to restore them. Raw INSV shows video track 0 on the
left and track 1 on the right. INSP and dual LRV retain their encoded layout.

Press **1** for Raw. **4**, **2** and **3** select Stitched with stabilization Off, Horizon and Full Lock respectively.
Full Lock is the default. Heading is relative to the start of the clip and can drift.

Choose **Horizon** or **Full Lock**, then click **Angle trim** beside Stabilization. Adjust **Roll** to level a
tilted horizon, **Pitch** to aim up or down, and **Heading** to turn left or right. Positive values rotate the
picture clockwise, look up and turn right respectively. Drag a number horizontally or use the minus and plus
buttons for 0.1° steps. Hold Shift for 1° steps. **Reset all** clears the three angles for this file.

Each photo or clip opens with its own defaults. Return to it in the same window to restore the projection, aim,
roll, zoom, crop, source, stitching, stabilization and angle trim. Cube visibility and snapping apply to the whole
window. Closing the window clears the session. Videos reopen paused at the beginning.

Raw and Off bypass the trim. Both current-view and 360° exports include active trim. A 360° export records the
angles in `metadata.json` and keeps the original motion samples in the CSV files. The camera files stay unchanged.

Switch while paused to compare the same frame. Use two fingers on the trackpad or drag to pan. Pinch, turn the mouse
wheel or hold Control while scrolling to zoom. The viewer tries to keep the point under the cursor in place. Near
a pole, this can require an impossible camera angle, so the view uses the closest stable position.

Press **P** for a 2:1 panorama and press it again to return to the previous framing. Raw Footage and Panorama let
you zoom into the original view and pan the crop. **R** or a double-click restores the full image in those views.
In a projected view, reset returns to the default Linear lens and view direction.

## Navigate with the reference cube

In Look Around, the cube follows the displayed frame. Each colored face names the direction you would see if you
clicked it. Front is the initial heading of the clip, not compass north. With stabilization Off the cube shows camera
tilt and heading. Horizon removes tilt, and Full Lock leaves only your own view changes. For files without motion
data, the cube uses the panorama's own axes.

| Gesture | Result |
| --- | --- |
| Click a face, edge or corner | Aim along one of 26 directions while keeping zoom, projection and roll. |
| Drag the cube | Turn and tilt the view. Hold Shift for yaw alone. |
| Drag the outer circle | Roll the picture around the view center. Double-click the circle to reset roll. |
| Press **C** or choose **View → Toggle Reference Cube** | Hide or restore the cube for this window. Dual-lens files also have a checkbox in the camera dropdown. |

Two-finger pan and pinch remain available. **X** or **Tab** hides the controls and the cube. The cube stays out of exports.
Both JPEG view commands include your roll, while a full-sphere export ignores manual view rotation.

## Compare seams

Press **4** and switch to Panorama to see the seams at one quarter and three quarters of the image width.
Pause on a frame with a nearby object crossing a seam and change **Stitching** to compare the results.

- **Feather** is the default. It crossfades the two lenses across a strip about 3.1° wide.
- **Optical Flow** estimates a local shift between lenses before blending each frame. It can reduce double edges.
  In low texture or where one lens sees behind an object, the match can be wrong or jump between frames.
- **Hard Cut** switches lenses at the midpoint. It makes alignment and exposure differences easy to spot.
- **No Fill** masks the entire blend strip in black, including overlap where both cameras recorded pixels.
  **Feather edges** fades each side into black by default. Turn it off to see a sharp boundary.

## Choose a lens

Drag the projection slider to blend from Linear through Tiny Planet. Turn off **View → Snap to Projection Presets**
in the macOS menu bar for fine adjustments. The dashed section previews the blend from Tiny Planet to Crystal Ball.
Releasing there always settles on the nearer endpoint. Click a preset to animate to it. Zoom and pan work between presets.

Press **L** for six clickable previews of the same frame. A narrow window keeps the slider in this picker.
Choosing a projection switches Panorama to Look Around.

| Lens | Starting field of view | Projection |
| --- | ---: | --- |
| Linear | 90° | Rectilinear. Straight lines stay straight. |
| Dewarp | 110° | Stereographic. Preserves local shapes but enlarges objects toward the edges. |
| MegaView | 135° | Balances edge enlargement and line curvature between Dewarp and UltraWide. |
| UltraWide | 155° | Cylindrical Mercator. Keeps horizontal pans steady and preserves local shapes. |
| Tiny Planet | 300° | Stereographic view centered on the ground. |
| Crystal Ball | 360° | Entire sphere in one circle. The opposite direction maps to the outer rim. |

The angle describes a level landscape view. Portrait windows use the longer dimension for scale so a narrow
window crops the sides. Crystal Ball fits the shorter dimension to keep the globe round.

Linear keeps lines straight but can elongate faces near the edges. Dewarp, MegaView and UltraWide trade some
line curvature for more natural proportions. Each can still change apparent size across the frame.

UltraWide uses a fixed cylindrical lens. A level horizontal pan slides the scene sideways. Tilting and rolling
rotate the same lens through the full range. The horizon can curve when tilted, and objects near the top and
bottom can appear larger.

The names follow [Studio's FOV picker](https://onlinemanual.insta360.com/studio/en-us/operation-guide/edit-function/adjust-the-perspective).
See [how the projections differ](../../docs/STUDIO-PROJECTIONS.md). Drag to tilt a planet.
Pinch or turn the mouse wheel to change its size. Tiny Planet limits mouse and two-finger panning to a half turn
per long edge of the viewport, even when fully zoomed out.

## Playback and export

| Action | Control |
| --- | --- |
| Open a file | ⌘O |
| Play, pause or replay | Space |
| Seek five seconds | Left or Right arrow |
| Preview while seeking | Drag the playhead in either direction |
| Jump to a position | Click the timeline |
| View file details | I |
| Adjust light and color | A |
| Hide or restore the controls | X or Tab |
| Toggle the filmstrip | V or B |
| Camera settings | Shift+V |
| Full screen | F |
| Export | E |

While you drag or jog an INSV, Viewer prepares nearby frames in the direction you’re moving. It uses smaller previews and targets the clip’s frame rate up to 60 fps. A fast drag across a long clip can skip to keyframes. Release to see the original at the selected time and return to playing or paused.

The Export menu shows two ways to save the current framing as a JPEG without the controls. Each shows its output
dimensions before you save.

- **Save view at source detail** estimates one output pixel per source pixel at the center of the view. A wide view can exceed
  the window resolution. Zooming in can produce a smaller image. For example, a 11904-pixel photo in landscape
  Linear view gives about 3789 pixels across at 90° and 805 at 24°. Raw Footage and Panorama use the native crop
  dimensions. Exports are limited to the source pixel count and 16384 pixels on either side.
- **Save view at window size** uses the displayed image's backing resolution, including Retina scaling.

**Export full panorama** and **Export 360°** use the original lenses and the chosen stitching and stabilization.
With **Stabilization** set to **Off**, exports preserve camera motion like the CLI’s `--camera-frame` option.
They write the entire sphere, independent of the lens and zoom, alongside timing and motion data. Choose a destination
folder with room for a new directory named after the source. Video exports preserve source audio. H.264 uses software
encoding. HEVC uses VideoToolbox. The viewer plays silently.

## Development

From the [project directory](../../README.md), run the following on a Mac with Xcode, Rust and FFmpeg installed.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}"
cargo test --locked -p insta360-viewer
./scripts/insta360.py view --bundle
```

The bundle is in `build/Insta360 Viewer.app`. To make a local installation, move it to `~/Applications` and select
it under Finder's **Get Info → Open with → Change All** for INSP and INSV. Quit any previous instance to load a new build.

[Renderer.swift](native/Renderer.swift) uses ImageIO for full-resolution stills and AVFoundation for the two original
video streams. Metal samples the decoder textures directly. GPUI displays the result through an IOSurface. Reframing
a paused original reuses the decoded surfaces. The software fallback and LRV preview request 12 fps. Single-lens
proxies display flat with their track rotation. A stitched file has no original lens pair or camera pose to recover.

Set `X5_PHOTO` and `X5_VIDEO` to a real INSP and a multi-second INSV to check playback, seeking, capture, raw track order
and agreement between CPU and Metal projections. Run the timing test without competing decoders.

```sh
cargo test --locked --release -p insta360-viewer -- --ignored --nocapture --test-threads=1
```
