# Edit the location of an X5 shot

Run these examples from the repository root. Replace the sample coordinates with signed decimal degrees. South and
west are negative. Altitude is optional, in metres above sea level. Each file gets the same static position.

```sh
card="/Volumes/Insta360 X5/DCIM/Camera01"
out="$HOME/Movies/Located"
just insta360 gps show "$card"/IMG*093.insp "$card"/VID*099.insv
just insta360 gps set --lat 48.85837 --lon 2.29448 --altitude 35 --out "$out" "$card"/IMG*093.insp "$card"/VID*099.insv
just insta360 gps show "$out"/IMG*093.insp "$out"/VID*099.insv
```

Each result is a JSON line. Compare `camera` with `standard` for the native tag and the EXIF or QuickTime tag.
An empty location appears as `null`. Omit altitude to retain the existing value. An unset native altitude becomes
zero in the three-number camera field. A completely zero native triple is reserved for an empty location.

To edit an existing standalone file, use **one** of the following destination options.

- `--out DIRECTORY` writes new camera-format files with the same names. Existing destinations are refused.
- `--in-place` stages and checks a full copy, hard-links the original as `FILE.bak`, then replaces the file by rename.
  Keep space for the copy. A pre-existing backup or a filesystem without hard links stops the operation. The backup
  retains the original file attributes. The replacement has new timestamps and may lack Finder tags or other attributes.

```sh
just insta360 gps set --lat 48.8584 --lon 2.2945 --in-place "$out"/IMG*093.insp
```

Files are processed individually. If a batch stops at an error, earlier edits remain. Include a proxy explicitly if
you also want to tag it. GPS tags can disclose a private location when sharing the files.

The editor refuses destinations inside DCIM or below a camera file index. The [primary index](DCIM.md) duplicates
record 1 and would become stale. Keep edited files outside the card. It also refuses a timed GPS track, conflicting
video metadata and unsupported layouts. These edits do not synthesize a route, update the iOS library or change the
separate stitched export pipeline. Recognition by the camera and the iOS app remains unverified.

## Storage and validation

- On the sampled X5, v3 trailer record 1 contains protobuf field 11, a 24-byte `gps` value. Studio 5.9.4's ARM64
  `ImageExifMetadata::WriteGPSInfo` in `libstudio_worker.dylib` reads three little-endian doubles at offsets 0, 8
  and 16 as latitude, longitude and altitude. The editor patches that field in place in the staged file.
- All 167 originals and proxies on the sample card had zero bytes throughout that field and no timed GPS record 7.
  The 110 video and proxy files contained field 36, so a first GPS timestamp alone cannot establish a fix.
  The editor leaves source flags, timestamps and other trailer fields unchanged.
- INSP and JPG store GPS rationals in their first EXIF APP1 segment. The editor checks directory offsets and rejects
  overlapping data. INSV, MP4 and LRV use a QuickTime `©xyz` atom with an ISO 6709 string. The editor uses verified
  zero padding at the end of `moov/udta/free`. The beginning of that box contains opaque camera data.
- Test copies of all five formats retained their size, encoded media and all non-GPS trailer bytes. ImageIO read the
  signed EXIF coordinates and FFprobe read the QuickTime tag. A second edit retained the original altitude.
