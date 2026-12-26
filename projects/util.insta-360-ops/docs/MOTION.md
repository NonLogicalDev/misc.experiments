# X5 motion and orientation

The CSV preserves every inertial measurement unit (IMU) sample. The last four columns estimate the camera’s pose from
the gyroscope and accelerometer. They do not reproduce Insta360 Studio’s stabilization.

## Reading the CSV

| Columns | Meaning |
| --- | --- |
| `time_s` | Seconds relative to the first frame, including negative pre-roll and samples after the last frame. |
| `sensor_us` | Original camera clock in microseconds. This is a device clock, independent of the file date. |
| `raw_ax` … `raw_gz` | Six signed counts in sensor order. Add 32768 to recover each stored unsigned word. |
| `ax_g` … `az_g` | Specific force in units of standard gravity, in camera axes. At rest this points up. |
| `gx_dps` … `gz_dps` | Measured angular velocity in degrees per second, in camera axes, before estimated bias removal. |
| `qw,qx,qy,qz` | Scalar-first unit quaternion rotating camera vectors into the level world frame. |

Use a right-handed frame with +X right, +Y up and −Z forward. Forward faces INSV video track 0, or the right-hand
fisheye in a dual-lens INSP image. The camera axes correspond to `[sensor Z, −sensor X, −sensor Y]` for both sensors.
This convention describes the physical rig. A single-lens MP4 or JPEG may already include cropping or stabilization.

For a camera ray `v`, the world ray is `q · v · conjugate(q)` using Hamilton products and a pure-vector quaternion.
For rendering, [Motion::rotation](../src/core/src/motion.rs) returns the inverse matrix for sampling a world ray
in camera coordinates. It interpolates adjacent quaternions and holds the nearest endpoint outside the recorded span.

## On disk

Trailer record 1 holds protobuf fields. The decoder checks field 2 for `Insta360 X5` and field 62 for raw samples.
Record 3 repeats a 20-byte little-endian structure with a 64-bit timestamp, then six unsigned 16-bit words for
accelerometer X/Y/Z and gyroscope X/Y/Z. A count of 32768 represents zero. Nested fields 65.1 and 65.2 give the
full-scale ranges. On this card they were 32 g and 2000 °/s. Multiply signed counts by the range divided by 32768.

Field 24 gives the first frame’s timestamp in microseconds. When field 29 is set, field 28 gives an additional
offset in milliseconds. The decoder uses `time_s = (sensor_us − field_24) / 1e6 − offset_ms / 1000`.
Videos on this card declared 1.6 ms and photos omitted the offset. Many videos had 23 exposure entries in record 4
before the first displayed frame. The decoder uses the timestamp rather than assuming a fixed pre-roll length.

The [field definitions](https://github.com/AdrianEddy/telemetry-parser/blob/master/src/insta360/extra_info.rs),
[record parser](https://github.com/AdrianEddy/telemetry-parser/blob/master/src/insta360/record.rs) and
[clock handling](https://github.com/AdrianEddy/telemetry-parser/blob/master/src/insta360/mod.rs) in telemetry-parser
provide independent references for the structure, scales and offset convention.

## How the estimate works

1. Look for quiet 500-sample windows with mean angular speed below 1 °/s and total variance below 0.25 (°/s)².
   At least four such windows allow a per-axis median bias estimate. Otherwise the filter uses zero bias.
2. Integrate angular velocity between measured timestamps. Average up over the first second in a common frame.
3. Correct tilt gradually toward the accelerometer with a 1.5 s time constant. Ignore corrections when the
   magnitude differs from 1 g by at least 0.35 g. Remove yaw at frame zero to set a relative heading.

The decoder rejects empty or partial records, non-increasing timestamps and gaps over 10 ms. It does not apply
field 31’s factory calibration because its sign and applicability to the stored counts remain uncertain.

## Horizon lock

The camera’s forward direction can cross vertical during a swing. Projecting it onto the ground then turns a small
tilt into a large pan. Horizon uses the second column of the world-to-camera matrix, which gives world up in camera
coordinates. The shortest rotation from vertical to this vector corrects tilt and leaves rotation around gravity
visible. The calculation uses only the current pose, so seeking and playing through a frame give the same result.

When the camera is exactly upside down, up alone cannot identify a unique leveling rotation. The viewer uses a
half-turn around X there. Close to that position, small changes in tilt can still produce large changes in heading.

Full Lock uses the complete matrix. Stitched joins the two lenses with an identity matrix, preserving the camera
motion. Raw skips stitching altogether. The motion sidecars always describe the original camera.

## Checks and limits

A read-only test decoded 11 INSV, 27 INSP, 44 MP4, 30 JPEG and 55 LRV files. The INSV samples arrived about every
millisecond. Some photos repeated the same reading 100 times. Those provide a tilt estimate only.

Optical flow on video track 0 supported the axis permutation. Comparing the estimated up vector with a fit to the
camera’s panorama gave about 0.3° difference on one video and 2–3° on three photos. These are spot checks, not an
accuracy guarantee. Small mounting offsets, rolling shutter and exact exposure timing remain uncorrected.

Gravity constrains tilt but cannot determine compass heading. Yaw can drift, especially on long clips. Smooth,
very slow pans can resemble sensor bias. Sustained acceleration can tilt the estimated horizon. Keep the raw columns
if you plan to refit orientation or synchronize another camera.

## Matching a rendered frame

Each row of `frames.csv` corresponds to a zero-based frame in the export. `pts_s` is the encoded presentation time.
`camera_us` is the timestamp from the exposure record or field 24 for a photo. `motion_time_s` is the time used
to interpolate the orientation in `motion.csv`. The first row has time zero. A blank `exposure_s` means the
corresponding exposure record was absent. The quaternion describes the original camera even in a leveled export.
