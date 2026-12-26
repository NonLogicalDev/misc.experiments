# X5 card indexes and the camera album

Use `doctor` to compare files with the indexes on an X5 card or a copy of its DCIM directory. It opens files for reading
only. It does not rebuild indexes, rename media, launch Insta360 Studio or contact the camera or the Insta360 iOS app.

```sh
just insta360 doctor "/Volumes/Insta360 X5/DCIM"
just insta360 doctor "/Volumes/Insta360 X5/DCIM" --json
```

Run from the repository root. An error gives a nonzero exit status. Warnings alone leave the status at zero.
The JSON report lists paths and findings under `errors` and `warnings`. It omits camera serial numbers.

## Evidence from the sample card

The scan found 112 originals and 55 LRV proxies. All 112 primary entries matched the on-card metadata byte for byte.
Every video had a matching proxy. The hidden edit catalog held 111 entries. The gap was the first file of the one
observed split recording. The second segment had an edit entry and referred back to the first segment.

| Segment | Original ordinal | Proxy ordinal | Metadata group path ends in | Edit row |
| --- | ---: | ---: | --- | --- |
| 055 | 0 | 1 | `_00_055.insv` | Absent |
| 056 | 2 | 3 | `_00_055.insv` | Present |

The tool reports this as `split_edit_gap`. One split recording cannot establish a general rule. Both originals exist
in the primary catalog. The missing edit row alone does not establish that the camera or iOS app lost the recording.

### What the checks compare

Both catalogs use protobuf wire encoding. Repeated field 1 contains rows whose field 1 is an absolute camera path
such as `/DCIM/Camera01/VID_20260702_004057_00_055.insv`. The tool treats these strings only as lookup keys.

- In `fileinfo_list.list`, row field 2 is a copy of [trailer record 1](FORMAT.md). LRVs have no separate row.
- In `.editinfo_list.list`, top-level fields 2 and 3 matched the camera identifier and model. Their position in the
  file can vary. Row fields 2 and 3 were empty on the sample. Field 4 was 1. Field 6 varied and its meaning is unknown.
- Edit row field 5 contains five integers. On the card, the first resembled Unix milliseconds with a consistent
  eight-hour offset from the filename clock. The second agreed within a second with media duration converted to
  milliseconds. The third matched the group type. The fourth was 2 for INSV and INSP and 1 for MP4 and JPG.
  The fifth was 0. The tool checks duration, group type and the fourth value. It makes no timezone assumption.
- `VID_<date>_<time>_00_<id>.insv` and `.mp4` pair with `LRV_<date>_<time>_01_<id>.lrv` in the same directory.
  In metadata field 26, subfields 1, 2 and 3 hold group type, ordinal and group path. A proxy must agree on group
  type, path, camera, creation time and duration. Its ordinal must be one greater than the original's.
- Each recognized file must have an appropriate JPEG or MP4 signature and a valid v3 trailer with one metadata
  record. For video, field 9 matched the number of bytes before the trailer. Photos did not follow this size rule.
  Seven JPGs had empty group paths. The tool permits this.

### Interpreting a finding

| Finding | What to check next |
| --- | --- |
| `unreadable_catalog`, `invalid_row` | Check whether the copy includes hidden files. Compare the indicated index or row with an intact backup. |
| `stale_entry`, `unindexed_original`, `missing_edit` | Compare the exact path, capture ID and extension in the copy, original card and both catalogs. |
| `missing_proxy`, `orphan_proxy`, `proxy_mismatch` | Locate the corresponding VID or LRV from the same capture and check its group. |
| `metadata_mismatch`, `edit_mismatch`, `group_mismatch` | Use `just insta360 inspect FILE` and compare the recorded metadata with a known-good copy. |
| `invalid_media` | Check the signature, trailer and size. Retain the original before investigating any recovery. |

The scan covers lowercase X5 media extensions under `Camera*` directories. It skips hidden files such as macOS
AppleDouble sidecars. It does not validate the contents of every encoded frame, inspect `MISC` thumbnails or infer
album visibility. The checks are based on a single card. Other camera modes and firmware versions may differ.

For a camera or iOS album issue, compare the affected capture IDs in camera playback and the iOS app's connected
camera album with these results. The app's downloaded copies are a separate observation. No camera or iOS playback,
cache refresh behavior or index regeneration was verified by this filesystem scan.
