# Optional learned audio analysis

This local sidecar computes high-dimensional audio vectors with the pretrained LAION music-and-speech CLAP model, then projects successful results to two dimensions with UMAP. The app can export a manifest for manual analysis and import the completed output; its baseline remains available. It never sends audio to a service. The installation and model download below access the network; analysis itself loads the model from local files only.

CLAP is a useful semantic audio representation, not a proven best representation for every sample. Its music-and-speech model covers music as well as speech. Compare results with timbral descriptors and actual listening before relying on its neighborhoods. Short one-shots, long loops and stereo details may need different approaches. UMAP preserves neighborhoods approximately, not meaningful axes or reliable global distances; use the original vectors for nearest-neighbor search. Rebuilding a layout can move every point. This pipeline does not classify, identify songs, or compute Shazam-style fingerprints.

## Setup

Requires Python 3.10–3.12, [uv](https://docs.astral.sh/uv/) and substantial disk space and RAM for PyTorch and model weights. From this directory:

```sh
uv sync
uv run huggingface-cli download laion/larger_clap_music_and_speech --local-dir ./models/larger_clap_music_and_speech
```

The download is an explicit user action; no model files are included. Record the revision reported by Hugging Face when downloading for reproducibility. The [model card](https://huggingface.co/laion/larger_clap_music_and_speech) lists Apache-2.0; review its terms and all dependency licenses before redistribution. The upstream [CLAP project](https://github.com/LAION-AI/CLAP) documents model details. A local smoke test on three copied Vinyl Drums samples produced three normalized 512-dimensional embeddings and finite UMAP coordinates, with matching SHA-256 values and no errors. This checks execution, not perceptual quality. The first UMAP run can take over a minute while Numba compiles.

## Run

Create `input.json` with unique string IDs and absolute paths. An optional `fingerprint` is a lowercase SHA-256 digest of the entire file. If supplied, the sidecar verifies it before analysis, reports a mismatch as a per-file error, and returns the same digest with the result. This is file-integrity metadata, not an acoustic fingerprint. For example:

```json
{"samples":[{"id":"kick-1","path":"/absolute/path/kick.wav"},{"id":"snare-1","path":"/absolute/path/snare.wav"}]}
```

```sh
uv run python -m sample_space_analysis --input input.json --output output.json --model ./models/larger_clap_music_and_speech
```

The output has `schema_version`, `provenance`, `samples`, and `errors`. Each successful sample contains its ID, L2-normalized embedding, number of windows, and `x` and `y`. Failed files are reported by ID, and are omitted from the projection. Fewer than three successful files yield `null` coordinates because a useful UMAP neighborhood cannot be estimated. A pipeline or projection failure exits nonzero without replacing the output. The model is used on CPU. Inference may be slow; output JSON can be large.

Preprocessing averages channels to mono, resamples to 48 kHz, divides the entire file into nonoverlapping 10-second windows, zero-pads the final window, normalizes each window vector, averages them, and renormalizes. All windows receive equal weight, including a short final window. This trades away stereo placement and temporal ordering, and zero padding can affect short sounds; compare alternatives against real material. SoundFile's installed libsndfile determines supported formats. Silence and corrupt files may fail. The seeded UMAP is reproducible only within compatible dependency/runtime versions; CPU and dependency differences can affect results. Versions and preprocessing are recorded; `model_revision` is read from Hugging Face download metadata when present; it can be null for other model directories, so retain the download revision alongside the model.
