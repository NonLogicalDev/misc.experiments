# Insta360 Viewer for iPhone and iPad

Open a recording from Files or browse an SD card in place. Viewer has no import step and never writes to the card.

1. Connect the reader and wait for the volume to appear under **Browse** in Files.
2. In Viewer, tap **Browse Folder** and choose the card, its **DCIM** folder or **Camera01**.
3. Tap a thumbnail. The arrows move between shots. Close the viewer to return to the grid.

Use **Open Files** for individual photos and movies on the device or in a Files provider. A provider may need to download
a remote file. For a split recording, choose its folder or select both lens files together.

## Viewing

- Drag to look around. Pinch to zoom. Double-tap to recenter.
- Switch to **Panorama** for the whole sphere. Tap a point in the panorama to look in that direction.
- In **Look Around**, use the **right stick** to turn and the **left stick** to zoom. Push up to zoom in.
- Push the **left stick** straight left or right to blend projections. Push farther to move faster.
  Return to center before switching between zoom and projection.
- Press **X** to hide or restore the controls and **Y** to toggle the filmstrip. **B** resets the view.
- Squeeze **LT** to roll counterclockwise or **RT** to roll clockwise. More pressure turns the view faster.
- Press **A** to play or pause a video. Press it at the end to replay.
- Hold the **left bumper** and tilt the **left stick** left or right to jog backward or forward. Tilt farther for up to 12× speed. Viewer slows the jog when needed to keep motion steady. Center the stick or release the bumper to return to the previous play or pause state. Center the stick before changing projection.
- Hold the **left bumper** and press D-pad left or up to go back five seconds, right or down to go forward.
  Hold the direction to keep seeking. A paused video stays paused.
- Hold the **right bumper** and press D-pad left or right to step through the six projections.
- Press D-pad left or up for the previous shot, right or down for the next. Hold to accelerate up to 24 files
  per second. Release to open the selected original.
- On a keyboard, **X** hides or restores the controls and **V** toggles the filmstrip.
- Tap the image to hide or show controls. Tap Play to start a movie. Drag the playhead to preview frames as you move.

While you drag or jog an INSV, Viewer prepares nearby frames in the direction you’re moving. It uses smaller previews and targets the clip’s frame rate up to 60 fps. A fast drag across a long clip can skip to keyframes. Release to see the original at the selected time and return to playing or paused.

| Source | Viewer behavior |
| --- | --- |
| INSP | Shows the embedded panorama when available, then attempts full-resolution stitching. |
| INSV | Decodes both lens tracks and applies the recorded motion and lens calibration in Metal. |
| LRV | Plays a standalone flat or dual-lens proxy. |
| JPEG, HEIC, PNG | Treats 2:1 images as panoramas. Other images open flat. The long edge is limited to 8192 pixels. |
| MP4, MOV | Treats 2:1 video with an identity display transform as a panorama. Other movies play flat. |

Camera playback is silent. Standard movies use AVPlayer with audio. X3 pairs and X4 recordings are experimental.
Unsupported calibration, missing companion files or decoder limits can leave only the embedded preview available.

## Files integration

The [Quick Look extensions](../../plugins/ios-quicklook/) are embedded in Viewer. In Files, touch and hold an INSP,
INSV or LRV and choose **Quick Look**. The preview uses the same gestures and transport as the app. It uses the
embedded INSP panorama or a reduced decode when the poster is absent. For full detail, open the original in Viewer.

Thumbnails require a supported camera poster. If Files grants access to only one half of a split clip, open the
folder in Viewer. Standard photos and movies keep the system's normal Quick Look handling.

## Build

Use an Apple silicon Mac with Xcode, its iOS platform and Simulator runtime, and Rust installed through rustup.
From the [project directory](../../../README.md), run

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
open src/viewer/ios/Viewer.xcodeproj
```

Choose the **Viewer** scheme. For a device, set the same signing team on **Viewer**, **ViewerPreview** and
**ViewerThumbnail**. If the identifiers are taken, change the app identifier and keep the same prefix on both
extensions. Select an iPhone or iPad and press **Run**. The CameraBridge target builds the Rust library automatically.

The Mac test harness checks folder selection, paired names, pixel layout and memory-limited decoding. Optionally
pass a card root to test real thumbnail reads. It does not install an app.

```sh
./src/viewer/ios/test.sh
./src/viewer/ios/test.sh "/Volumes/Insta360 X5"
```

For device testing, open a folder on a card, pan a photo, rotate the device, play and seek a video, then close and
reopen the folder. Check thumbnails and Quick Look separately in Files. Verify the app can reopen media after
disconnecting and reconnecting the reader.
