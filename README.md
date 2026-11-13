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

Choose **Add sample folder** to scan a folder recursively. Add more folders as needed. The app saves folder paths, measured features, embeddings and fingerprint landmarks in the local catalog. On macOS the default catalog is `~/Library/Application Support/Sample Space/catalog.json`; it contains file paths and derived data, not copies of the source audio. Removing a folder from the library does not delete its files.

Use **Rescan all** after adding, changing or removing files. The scan reuses records when file size and modification time are unchanged. It reports unsupported or unreadable files, and processes changed files again. Renaming or moving a source file requires a rescan. A damaged or unreadable catalog is preserved and blocks operations that would overwrite it.

The scanner recognizes WAV, WAVE, AIFF, AIF, FLAC, MP3, M4A and OGG files. Source files and decoded audio are subject to size limits; files that cannot be decoded within those limits are reported. FFmpeg is used where the built-in WAV decoder cannot read a file. Scan and analysis run in the background and show status in the app.

Filter by name or path, library folder, format, channel count, duration, brightness, RMS level and sample rate. Color the map by brightness, duration, level or zero-crossing rate. Select a point or list entry to inspect and audition it. **Find similar sounds** compares the selected sound's full learned vector with others that have vectors.

## Sound map

The initial map uses PCA of standardized measured descriptors, including energy, spectral bands, spectral centroid, zero-crossing rate and a coarse envelope. After a successful scan, the app starts local CLAP analysis and uses UMAP to project the learned vectors when enough samples are available. The app saves vectors and reuses them when the file and analysis version match. Use **Retry / rebuild sound map** to retry or rebuild, or **Cancel analysis** to stop a running job. The UI reports analysis errors; the measured-feature map remains available if learned analysis cannot complete.

CLAP vectors represent one view of sound character, not a proven best match for every sample or listener. A two-dimensional projection approximates neighborhoods; its axes and long distances do not have fixed musical meanings, and rebuilding can move points. Similarity search uses the full vectors rather than distances on the map. Evaluate the results by listening to your own samples. See [analysis details](analysis/README.md) for preprocessing and limits.

## Match a recording

**Match a recording** compares an audio excerpt against a local index of the library's acoustic landmarks. Results are candidates with uncalibrated vote counts, not confirmed identities or confidence scores. Listen to verify a candidate. The matcher does not query a commercial catalog or identify arbitrary songs. Very short, quiet, noisy, pitch-shifted or time-stretched audio may have few usable landmarks or fail to match. A separate SHA-256 digest records byte identity; it is not an acoustic fingerprint.

## Development checks

After building the frontend, run `go test ./...` and `go test -race ./...`. The tests cover generated audio and catalog behavior. See the [analysis README](analysis/README.md) for sidecar tests and model details.
