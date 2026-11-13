# Sample Space

A local desktop sample browser built with Go, Wails, TypeScript and React. Scan a folder of WAV files, explore a zoomable map, filter by measured properties and audition sounds. Source audio is read, never rewritten.

## Run

Install Go, Node.js and the [Wails v2 CLI and platform dependencies](https://wails.io/docs/gettingstarted/installation/). From the project root, run `wails dev`. For a production build, run `wails build`. Wails installs the frontend dependencies and builds the frontend. The repository does not include model weights.

Choose a folder in the app. The current library exists in memory and is lost when the app closes. A scan supports uncompressed integer PCM and 32-bit float RIFF/WAV files up to 128 MiB each. Unsupported or unreadable WAVs are reported; other file formats are not indexed. Large folders can take time to scan.

The default map uses PCA of standardized measured descriptors, including energy, spectral bands, spectral centroid, zero-crossing rate and a coarse envelope. It is a baseline, not a learned embedding. The axes have no fixed musical meaning; relative position is an approximation. Changing the library may move every point.

## Learned map (experimental)

The optional [analysis sidecar](analysis/README.md) computes CLAP audio vectors and a UMAP projection locally. It requires a separately installed Python environment and downloaded model. A local smoke test generated and imported embeddings for three real drum samples; similarity quality has not yet been evaluated. In the app export an analysis manifest, follow the sidecar's setup and run instructions, then import the resulting JSON. The import requires successful results for every currently scanned file and at least three samples. The app retains the imported vectors in memory, and the map resets on rescan or restart. UMAP does not preserve all distances or provide meaningful axes. Listen to evaluate neighborhoods.

## Recording candidates (experimental)

Choose a WAV excerpt to compare with the currently scanned library. The local landmark matcher reports candidates and uncalibrated vote counts; listen to verify them. It is not a commercial music catalog. It processes library files sequentially on every query, so large libraries or long recordings can be slow and memory-intensive. Results have not been evaluated for noisy recordings, compression, different sample rates, pitch shifts or time stretching. Unsupported or unreadable reference files are skipped. A separate SHA-256 digest identifies byte-identical files; it is not an acoustic fingerprint.

## Development checks

After building the frontend, run `go test ./...` and `go build .`. The audio and fingerprint tests include generated signals. See the sidecar README for its separate checks and limitations.
