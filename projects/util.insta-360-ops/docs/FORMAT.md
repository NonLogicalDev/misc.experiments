# Insta360 media layout

The measurements below come from one X5 card. All 167 non-hidden media files in `DCIM/Camera01` had v3 trailers.
Exclude the hidden macOS `._` files. The dates in names and camera metadata do not establish sensor timing.

## Media before the trailer

| Files | Content observed |
| --- | --- |
| 11 INSV | ISO base media container with two 2880×2880 HEVC tracks at 30000/1001 fps and an AAC track. |
| 27 INSP | JPEG beginning with FF D8. The 11904×5952 image contains two 5952×5952 fisheyes. |
| 44 MP4 | One HEVC track at 3840×2160 or 2160×3840 plus AAC. |
| 30 JPG | JPEG at 4096×4096, 4096×2304, 3840×2160 or 2160×3840. |
| 55 LRV | H.264 plus AAC. The 11 dual-lens proxies are 1664×832. The others are 1280×720 or 720×1280. |

The camera also maintains index files under `DCIM` and thumbnails in `MISC`. The decoder uses the original file alone.
One INSP triggered a false GSM audio match in FFprobe. The tools explicitly select the JPEG demuxer for JPEG signatures.

## Trailer

Offsets count bytes. Integers are little-endian. [Trailer::read](../src/core/src/trailer.rs) seeks from EOF.

1. Read the last 72 bytes. At byte 32 the u32 size includes the footer. At byte 36 the u32 version is 3.
   Bytes 40–71 are the ASCII marker `8db42d694ccc418790edff439fe026bf`. Subtract the size from EOF for the base.
2. Immediately before that footer, read six bytes as u8 format, u8 record ID and u32 payload length.
   The length excludes these six bytes. The payload immediately precedes them.
3. In contiguous photos, repeat at the start of each payload back to the base. In indexed video, ID 0 holds
   10-byte entries with u8 ID, u8 format, u32 length and u32 offset relative to the base. Skip zero lengths.
   Seek to each indexed payload and verify its footer. Padding between indexed records is not another record.

The [telemetry-parser record list](https://github.com/AdrianEddy/telemetry-parser/blob/master/src/insta360/record.rs)
provides names for the older IDs. The following table separates observed layouts from interpretations.

| ID | Observed payload or interpretation |
| --- | --- |
| 0 | Video lookup table, 310 bytes on the checked INSV files. |
| 1 | Format 1, protobuf ExtraMetadata. All other observed record formats were 0. |
| 2 | Stitched NV12 poster on dual-lens sources. 40-byte header, then Y and interleaved UV. |
| 3 | Raw inertial samples. Each is a u64 time in µs and six biased u16 counts. |
| 4 | Exposure samples, u64 time in µs followed by a binary64 duration in seconds. |
| 5 | Extended thumbnail record in seven JPEGs. Payload encoding unverified. |
| 9 | AAA camera control data. 48-byte rows in the tested INSV files. |
| 10 | Anchors. The short test clip has seven five-byte entries. |
| 11 | AAA simulation data. 267-byte rows on the tested INSV files. First u32 matches record 9 on the short clip. |
| 22 | Four dual-fisheye images on the inspected INSV. A 36-byte prefix precedes four 2076700-byte blocks. |
| 28 | 12793-byte auxiliary block on the sampled INSV files. Semantics unresolved. |
| 29 | Repeated nine-byte entries consistent with a u64 timestamp and a flag byte. Flag meaning unresolved. |

The poster header begins with u32 values 1, record length and 1. Width and height sit at offsets 16 and 20.
A dual-lens INSP carries a 2560×1280 panorama, an INSV a 1280×640 panorama. Each frame in the inspected ID 22
starts with a 28-byte header containing width, height and stride, then 1664×832 NV12 pixels. Its halves appear in
the reverse order to the main video tracks. The renderer uses the original tracks for export.

## Metadata and optics

Zword and REA identified the universal Mach-O slices of Studio 5.9.4's `libstudio_worker.dylib`. A separate static
read found protobuf message descriptors for `insta360.messages.ExtraMetadata`. In that build, the name field
started at file offsets 71116254 and 181649166. Those offsets do not apply to arbitrary builds. The core crate includes
[a field lookup](../src/core/src/schema.rs) and runs without Studio. Some fields on the card have no name
in that descriptor. Cross-check with the [public schema](https://github.com/AdrianEddy/telemetry-parser/blob/master/src/insta360/extra_info.rs).

- Fields 2 and 3 identify the model and firmware. Field 19 describes dimensions. Field 27 describes sensor cropping.
  Field 24 anchors the first frame. Fields 25 and 28 concern rolling shutter and the gyro clock.
- Fields 5, 53, 54 and 111 contain calibration strings. The renderer uses field 54, `offset_v3`. Field 80 was 1
  on the INSV samples. Studio names that order `TRACK0_STREAM10`. The first video track corresponds to the right
  photo half and the second calibration block. Swapping the two offsets gives the wrong lens centers.
- The 40 numbers in the dual v3 string are the lens count, two 19-number blocks and a final model code.
  Each block contains ξ, fx, fy, cx, cy, three angles, three translation terms, k1, k2, k3, p1, p2,
  calibration width, height and a lens code. The image uses a 10752×5376 calibration grid. The active square
  spans 5376 calibration pixels in photos and 5312 in these videos. Crop offsets default to zero.

[The renderer](../src/core/src/stitch.rs) maps longitude and latitude to a unit ray, rotates it to camera coordinates,
then projects through the appropriate lens. For front-facing −Z, the initial coordinates are
`(x, −y) / (ξ − z)`. For squared radius `r²`, multiply by `1 + k1 r² + k2 r⁴ + k3 r⁶`, add the tangential p1 and p2
terms, then apply focal lengths and principal point. See the [Gyroflow lens model](https://github.com/gyroflow/gyroflow/blob/master/src/core/stabilization/distortion_models/insta360.rs).

The relative roll estimate is 180° minus the two third angles, about −1.11° here. Matched features in several camera
posters suggested about −1.1°. This is an empirical approximation. The renderer assumes opposite optical axes,
ignores translation and by default blends across `|z| < 0.027`. It does not model depth or reproduce Studio's seam
selection.

[Optical Flow](../src/core/src/stitch/flow.rs) matches small patches at 512 positions along the seam in camera
coordinates. It offsets both lenses toward the match before blending. The Viewer caches this field for the current
decoded pair on the GPU. Panning and changing stabilization reuse the same field.

Hard Cut selects the front lens for negative Z and the rear lens otherwise. No Fill uses the same rule but masks
the blend strip and out-of-bounds samples in black. This strip marks the assumed seam, not a measured blind spot.
Feather edges smoothly ramps brightness from zero at `|z| = 0.027` to full at `|z| = 0.041`.

## Experimental X3 and X4 layouts

[Insta360’s file guide](https://onlinemanual.insta360.com/x4/en-us/operating-tutorials/storage/fileformat)
describes the move from two X3 files to one X4 container. The decoder checks the model, track geometry and
v3 calibration before stitching. A filename alone cannot establish that two files form a shot.

- X3 pairs have a square video track per file. The `_00_` file supplies the metadata. The `_10_` file may contain
  only video. The [pair reader](../src/core/src/pair.rs) compares camera and timing fields when present in both.
- X4 uses two square tracks. Field 80 identifies the first stream as `10` (value 1) or `00` (value 2).
  Raw preserves file order. Stitched views use stream `10` as forward to keep the IMU frame consistent with X5.
- A rectangular calibration can describe a square crop. Field 27 contains sensor dimensions, crop dimensions and
  signed offsets from center. The renderer scales about pixel centers and subtracts the crop origin before projecting.
  See the [window calculations in telemetry-parser](https://github.com/AdrianEddy/telemetry-parser/blob/master/src/insta360/rig.rs#L145-L175).

Synthetic tests cover file pairing, both track orders, crop offsets and motion clocks. The physical forward lens,
seam alignment and stabilization still need verification on original X3 and X4 files.

## Timing and evidence

[Motion notes](MOTION.md) define the clocks and axes. [Timeline](../src/core/src/timing.rs) finds the exposure row
whose timestamp equals field 24. Ten clips had 23 earlier rows. One continuation had 595. The renderer uses exposure
time differences to query motion. In the longest sample the measured clock differed from nominal cadence by about
36 ms near the end. The CSV preserves nominal output time and measured time separately.

The card check inspected all 167 sources and rendered one reduced frame from every INSP and INSV. A full-size
photo and a ten-frame clip were also exported, decoded and checked for spherical tags, audio packet preservation,
unit quaternions and expected row counts. Full-length export of the longest recordings remains untested.
