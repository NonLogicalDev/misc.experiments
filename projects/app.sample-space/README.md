# Sample Space

Sample Space is a local desktop browser for sample packs, built with Go, Wails, TypeScript and React. Add folders, explore a zoomable map of sound character, combine filters, audition samples and look for similar sounds. Sample Space reads source audio without rewriting it.

## Build and run

Install Go, Node.js and the [Wails v2 CLI and platform dependencies](https://wails.io/docs/gettingstarted/installation/). Install FFmpeg, including `ffmpeg` and `ffprobe`, for non-WAV formats and WAV formats the built-in decoder cannot read. From the project root:

```sh
wails dev
```

For a production app, run `wails build`. On the tested macOS setup, the build also needed the UniformTypeIdentifiers framework:

```sh
CGO_LDFLAGS='-framework UniformTypeIdentifiers' wails build
```

Wails installs the frontend dependencies and builds the frontend. Learned analysis additionally requires [uv](https://docs.astral.sh/uv/), Python 3.10–3.12, the Python dependencies and downloaded model weights. See [analysis setup](analysis/README.md). The weights are not committed to the repository.

## Browse a library

Choose **Add folder** to scan a folder recursively. Add more folders as needed. The app saves folder paths, measured features, embeddings and fingerprint landmarks in a local SQLite database at `~/Library/Application Support/Sample Space/catalog.sqlite` on macOS. It contains file paths and derived data, not copies of the source audio. Removing a folder from the library does not delete its files.

When upgrading from the former `catalog.json`, the app creates and checks a complete SQLite database before installing it. The original JSON file remains untouched as a recovery snapshot. Once you use the SQLite version, that JSON snapshot does not include subsequent changes: keep the SQLite file and its contents for normal backups. If migration fails, the app reports the error and preserves the JSON. Close the app before copying a catalog backup. The app uses the pure-Go `modernc.org/sqlite` driver (BSD 3-Clause); it does not require a separately installed SQLite server.

Use **Rescan** after adding, changing or removing files. The scan reuses records when file size and modification time are unchanged. It reports unsupported or unreadable files, and processes changed files again. Renaming or moving a source file requires a rescan. A damaged or unreadable catalog is preserved and blocks operations that would overwrite it.

The current app loads sample metadata and learned vectors into memory. Fingerprint landmarks stay in SQLite and matching reads one sample's landmarks at a time, so matching time grows with the library size without loading the whole landmark index. Large libraries still need sufficient RAM. The learned map is rebuilt when the library changes, which can take substantial time and memory. Analysis can be cancelled; embeddings already checkpointed are reused on retry. The old map remains until a complete new projection is ready.

The scanner recognizes WAV, WAVE, AIFF, AIF, FLAC, MP3, M4A and OGG files. Source files and decoded audio are subject to size limits; files that cannot be decoded within those limits are reported. FFmpeg is used where the built-in WAV decoder cannot read a file. Scan and analysis run in the background and show status in the app.

Filter by name or path, library folder, format, channel count, duration, brightness, RMS level and sample rate. Choose a measured dimension for either axis or color. Select a point or list entry to inspect it. Shift-click a point to audition it, or hold Shift and the mouse button while moving over points to audition them. Drag without Shift to pan. **Find similar sounds** compares the selected sound's full learned vector with others that have vectors.

## Sound map

The initial map uses PCA of standardized measured descriptors, including energy, spectral bands, spectral centroid, zero-crossing rate and a coarse envelope. After a successful scan, the app starts local CLAP analysis and uses UMAP to project the learned vectors when enough samples are available. The app saves vectors and reuses them when the file and analysis version match. Use **Re-analyze** to retry or rebuild, or **Cancel analysis** to stop a running job. The UI reports analysis errors; the measured-feature map remains available if learned analysis cannot complete.

CLAP vectors represent one view of sound character, not a proven best match for every sample or listener. A two-dimensional projection approximates neighborhoods; its axes and long distances do not have fixed musical meanings, and rebuilding can move points. Similarity search uses the full vectors rather than distances on the map. Evaluate the results by listening to your own samples. See [analysis details](analysis/README.md) for preprocessing and limits.

The measured axes and color choices include brightness, RMS level, peak level, duration, zero crossings, spectral flatness, spectral flux, spectral rolloff, spectral bandwidth, attack time, crest factor, estimated pitch, pitch confidence and periodicity. Pitch and periodicity are signal estimates, not instrument labels or musical key. Some measurements are unavailable for silent, very short or unsuitable sounds. A sound with an unavailable axis value is not plotted; the map reports the count. An unavailable color value is gray.

To explore a repeatable combination, enter a seed and choose **Mix dimensions**. Each seeded axis combines up to three normalized measurements that are available across the full library and vary within it. The labels show which measurements were selected. The same seed and unchanged library reproduce the same combinations regardless of filtering or sample order. Use **New seed** for a different combination. Seed and axis choices are saved locally. Adding, removing or reanalyzing samples can change the available dimensions and their ranges.

## Find sounds from examples

Select a sound and create an example group. Add examples to a group to guide its automatic matches. Compatible sounds join the group containing their closest example, subject to **Minimum similarity**. Open a group to see its examples and assigned sounds; select **Show all** to see every match. Scores describe similarity, not confidence.

Select a sound in the pool or map, choose a group in **Group for selected sound**, and use **Add to group** or **Remove from group**. These manual choices override automatic matching and persist locally. Removing a sound leaves it unassigned; **Use automatic match** clears the override. Examples determine similarity, so remove an example from its group's Examples list before changing its assignment. Removing the final example deletes that group. Deleting a group clears manual assignments to it.

Group colors show membership, and larger automatically matched points indicate stronger similarity. Gray means unassigned. Groups use full CLAP vectors, so colors can cross boundaries on the two-dimensional map. Manually assigned sounds are labeled **Manual** rather than given a similarity score.

## Match a recording

**Match a recording** compares an audio excerpt against a local index of the library's acoustic landmarks. Results are candidates with uncalibrated vote counts, not confirmed identities or confidence scores. Listen to verify a candidate. The matcher does not query a commercial catalog or identify arbitrary songs. Very short, quiet, noisy, pitch-shifted or time-stretched audio may have few usable landmarks or fail to match. A separate SHA-256 digest records byte identity; it is not an acoustic fingerprint.

## Development checks

After building the frontend, run `go test ./...` and `go test -race ./...`. The tests cover generated audio and catalog behavior. To test seeded combinations and build the frontend:

```sh
cd frontend
mkdir -p /tmp/sample-space-dimension-tests
./node_modules/.bin/tsc src/dimensions.ts --target es2020 --module commonjs --skipLibCheck --outDir /tmp/sample-space-dimension-tests
node tests/dimensions.cjs /tmp/sample-space-dimension-tests/dimensions.js
./node_modules/.bin/esbuild src/groupAssignments.ts --bundle --platform=node --format=cjs --outfile=/tmp/sample-space-dimension-tests/group-assignments.cjs
node tests/group-assignments.cjs /tmp/sample-space-dimension-tests/group-assignments.cjs
npm run build
```

See the [analysis README](analysis/README.md) for sidecar tests and model details.
