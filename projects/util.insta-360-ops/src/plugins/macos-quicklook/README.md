# Finder Quick Look

Select an INSV, INSP or LRV file in Finder and press **Space** to preview it. The **Open with** button shows
your default app for that file type.

X4 dual-track clips and X3 pairs are experimental. Quick Look needs permission to read both X3 lens files.
If Finder only grants access to the selected file, open the pair in Viewer. A file without an embedded poster
may have no thumbnail. For 360° playback, Quick Look also needs calibration, motion and exposure data.

In a 360° perspective view, pan with two fingers on the trackpad or drag with the mouse. Pinch, turn the mouse wheel
or hold Control while scrolling to zoom. Double-click or click the crosshair to reset the view. The **…** menu lets
you turn 45° at a time or zoom in steps. You can also navigate while paused. In hosts that report pointer movement,
the controls fade while viewing photos or playing video. Move the pointer to bring them back.

- INSV starts with the camera poster, then plays a silent, orientation-corrected perspective view.
  Drag the timeline to seek, skip 10 seconds in either direction or pause to inspect a frame. The two times show
  elapsed and remaining playback. Click Replay at the end to start again.
- INSP opens the camera’s embedded panorama first. The view sharpens when the full-resolution photo finishes
  decoding. You can pan and zoom while it loads. Choose **Panorama** for a 2:1 overview. Click anywhere
  in the panorama to face that direction, or choose **Look Around** to keep your previous framing. Both views use
  the original lenses when available.
- LRV opens a low-resolution video proxy directly. A single-lens clip plays in landscape or portrait according to
  its display rotation. A dual-lens clip supports the same pan, zoom and playback controls as INSV. The original
  video does not need to be present.
- Finder thumbnails use the embedded camera image for all three formats. They work independently of Space-bar
  previews and do not add files to the card. Enable **Show icon preview** for the folder if thumbnails are hidden.

## Build and install

Run from `projects/util.insta-360-ops` on a Mac with Swift, Rust, Metal and the Apple SDK.

```sh
./src/plugins/macos-quicklook/build.sh
./src/plugins/macos-quicklook/test.sh
```

The build produces `build/quicklook/Insta360 Quick Look.app`. It signs both extensions and the host locally, then checks
both signatures. Set `SIGN_IDENTITY` to use another signing identity. The build does not install the app.

To install, copy the host app to `~/Applications` and launch it once. If needed, enable **Insta360 Panorama** under
Quick Look extensions in System Settings. Check the selected version and path with the following command.

```sh
pluginkit -m -v -i dev.nonlogical.Insta360QuickLook.Preview
pluginkit -m -v -i dev.nonlogical.Insta360QuickLook.Thumbnail
```

To disable either extension, use `pluginkit -e ignore -i` followed by its identifier. Other apps may register for
the same types. Both extensions handle the imported types and Studio's dynamic types. The imported types conform to
`public.data` so macOS does not send them to generic decoders. A running thumbnail service can retain old associations.

## Verification

Run `TEST_VIDEO_LAYOUTS=1 ./src/plugins/macos-quicklook/test.sh` with FFmpeg and libx265 to check playback and
seeking with synthetic dual-track and paired files.

The default tests exercise poster color and malformed input. Pass original files to check real previews in memory.
The photo test checks two-axis panning, drag direction, wheel and Control-scroll zoom, pinch reversal and zoom limits.
It also renders perspective and overview frames offscreen in Metal and compares their center pixels.
Video tests decode consecutive frames at the start and after seeking to 55% of each clip. The LRV test also checks
the file types declared by both extensions, flat image orientation against the poster, and camera calibration and
Metal-compatible surfaces for dual-lens clips. These checks require GPU and native video services.

Set `CAMERA_DIR` to the folder containing the recordings. The last command also requests system thumbnails through
Quick Look. Run it after installing the extension. The tests keep decoded images in memory.

```sh
./src/plugins/macos-quicklook/test.sh "$CAMERA_DIR"/{IMG*.insp,VID*.insv,LRV*.lrv}
X5_TEST_FINDER=1 ./src/plugins/macos-quicklook/test.sh "$CAMERA_DIR"/LRV*.lrv
```

In Finder, check two-finger pan and pinch zoom with a photo, an INSV and a dual-lens LRV. Confirm the time advances
during playback. Pause, pan, reset, seek and resume. On the development Mac the
command-line `qlmanage -p` test crashed in ExtensionFoundation during connection setup. Finder loaded the extension
and supported playback, directional controls and seeking on an actual X5 clip.

## Source layout

| Folder | Contents |
| --- | --- |
| [host](host/) | App that registers the two Finder extensions. |
| [preview](preview/) | Interactive preview controller and Mac playback controls. |
| [thumbnail](thumbnail/) | Finder thumbnail extension declaration. |
| [shared](shared/) | Sandbox entitlements for the Mac host and extensions. |
| [Apple core](../../core/apple/) | Shared poster decoder, thumbnail provider, video readers, Metal renderer and Rust bridge. |
| [tests](tests/) | Standalone Swift checks for poster, photo, video and LRV. |

Each bundle keeps its own `Info.plist` beside its Swift entry point.

## Implementation

[Poster.swift](../../core/apple/Poster.swift) seeks directly to record 2. It assumes full-range BT.601 for the NV12 poster.
[PreviewProvider.swift](preview/PreviewProvider.swift) presents a view-based Quick Look controller and uses a monotonic clock.
[Video.swift](../../core/apple/Video.swift) reads both lens tracks with AVAssetReader and checks that timestamps agree. Metal samples
the original full-resolution luma and chroma planes directly. Playback needs no temporary files or FFmpeg subprocess.

[LRV.swift](../../core/apple/LRV.swift) reads one H.264 track. On the sample card, 44 single-lens clips contained 1280×720 or
720×1280 frames. After applying the track transform, 32 were landscape and 12 were portrait. The other 11 clips
contained two 832×832 lenses side by side. Their right half matches the first INSV track. The reader restores
track order before handing the pair to the existing 360° renderer.

The [Rust bridge](../../core/apple/bridge/lib.rs) loads the same calibration, exposure timestamps and motion estimate as the CLI.
[Viewport.swift](../../core/apple/Viewport.swift) projects each display pixel through the selected view and the camera rotation.
It samples both lenses near the seam. It retains the last frame so navigation works while paused.

For INSP, ImageIO decodes the original JPEG once in the background. The front lens is on the right side of that
image. Metal samples the calibrated lens pair for each displayed pixel, including in the overview. The extension
maps page-aligned RGBX pixels directly into a texture and falls back to a copy for other alignments. The original
texture takes about 270 MiB. ImageIO can use additional memory during decoding.

[ThumbnailProvider.swift](../../core/apple/ThumbnailProvider.swift) scales the embedded poster into the requested thumbnail rectangle.
A 256-point system request at 2× scale returned a 512×256 thumbnail for all 38 originals. All 55 proxies returned
a thumbnail with a 512-pixel long edge and the same aspect ratio as the camera poster.

For dual-lens clips the camera poster remains visible while motion data loads or if calibration fails. Reading a long
clip's IMU history can take time and memory. Finder playback does not use audio or modify the source.
